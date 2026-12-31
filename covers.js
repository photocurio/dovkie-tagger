// Finds the cover of an album that has none on disk. It asks your Lyrion server
// first, if the LMS setting names one. If that has no cover, it finds the album
// on MusicBrainz and takes its front cover from the Cover Art Archive. Found
// covers are kept in a cache folder, never in the music folders or the tags.

const crypto = require( "crypto" )
const fs = require( "fs" )
const path = require( "path" )

const AGENT = "dovkie-tagger/0.1.0"
const RETRY_AFTER = 24 * 60 * 60 * 1000 // look again a day after finding nothing

const sleep = function ( ms ) { return new Promise( function ( r ) { setTimeout( r, ms ) } ) }

// The album name without the extras that folder names pick up.
function cleanAlbum ( name ) {
	const cleaned = name
		.replace( /^unknown year - /i, "" )
		.replace( /(?!^)[([{].*?[)\]}]/g, "" )
		.replace( /\b(cd\s*\d+|dis[ck] \d+( of \d+)?|\d+ of \d+)\b/gi, "" )
		.replace( /[\s\-–:,]+$/, "" )
		.trim()
	return cleaned || name
}

// For comparing titles: no accents, punctuation, case or leading "The".
function plain ( s ) {
	return s.normalize( "NFKD" ).toLowerCase().replace( /&/g, " and " ).replace( /['’]/g, "" )
		.replace( /[^\p{L}\p{N}]+/gu, " " ).trim().replace( /^the /, "" )
}

// MusicBrainz allows one request a second, so requests wait their turn.
let turn = Promise.resolve()
function musicbrainz ( query ) {
	const result = turn.then( async function () {
		const url = "https://musicbrainz.org/ws/2/release-group?fmt=json&limit=25&query=" + encodeURIComponent( query )
		let res
		// It often answers 503 when it's busy, and asks for another try a second later.
		for ( let tries = 0; tries < 6; tries++ ) {
			if ( tries ) await sleep( 1500 )
			res = await fetch( url, { headers: { "User-Agent": AGENT }, signal: AbortSignal.timeout( 15000 ) } )
			if ( res.status !== 503 ) break
		}
		if ( !res.ok ) throw new Error( "MusicBrainz answered " + res.status )
		return ( await res.json() )["release-groups"] || []
	} )
	turn = result.catch( function () {} ).then( function () { return sleep( 1100 ) } )
	return result
}

// Only an album with the same title counts: a wrong cover is worse than none.
async function findAlbums ( artist, album ) {
	const phrase = function ( s ) { return `"${s.replace( /["\\]/g, " " )}"` }
	const title = cleanAlbum( album )
	const groups = await musicbrainz( `releasegroup:${phrase( title )} AND (artist:${phrase( artist )} OR artistname:${phrase( artist )})` )
	const rank = function ( g ) { return ( g["primary-type"] === "Album" ? 0 : 2 ) + ( g["secondary-types"]?.length ? 1 : 0 ) }
	return groups
		.filter( function ( g ) { return plain( g.title ) === plain( title ) } )
		.sort( function ( a, b ) { return rank( a ) - rank( b ) } )
		.slice( 0, 3 )
}

async function frontCover ( id ) {
	const res = await fetch( `https://coverartarchive.org/release-group/${id}/front-500`,
		{ headers: { "User-Agent": AGENT }, signal: AbortSignal.timeout( 30000 ) } )
	if ( res.status === 404 ) return null
	if ( !res.ok ) throw new Error( "Cover Art Archive answered " + res.status )
	return Buffer.from( await res.arrayBuffer() )
}

// The year an album first came out, as text, or "" if MusicBrainz doesn't say.
// Remembered in the folder, so each album is asked about once.
async function findYear ( artist, album, folder ) {
	const key = crypto.createHash( "sha1" ).update( plain( artist ) + "\n" + plain( album ) ).digest( "hex" )
	const file = path.join( folder, key + ".txt" )
	const saved = await fs.promises.stat( file ).catch( function () { return null } )
	if ( saved?.size || ( saved && Date.now() - saved.mtimeMs < RETRY_AFTER ) ) return fs.promises.readFile( file, "utf8" )
	const found = ( await findAlbums( artist, album ) ).find( function ( g ) { return /^\d{4}/.test( g["first-release-date"] ) } )
	const year = found ? found["first-release-date"].slice( 0, 4 ) : ""
	await keep( file, year )
	return year
}

// The cover Lyrion shows for this album, or null. Only reads from the server.
async function lyrionCover ( artist, album, server ) {
	const res = await fetch( new URL( "/jsonrpc.js", server ), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify( { id: 1, method: "slim.request", params: [ "", [ "albums", 0, 50, "search:" + plain( album ), "tags:laj" ] ] } ),
		signal: AbortSignal.timeout( 5000 ),
	} )
	if ( !res.ok ) throw new Error( "Lyrion answered " + res.status )
	const found = ( ( await res.json() ).result?.albums_loop || [] ).find( function ( a ) {
		return a.artwork_track_id && plain( a.album ) === plain( album ) && plain( a.artist || "" ) === plain( artist )
	} )
	if ( !found ) return null
	const img = await fetch( new URL( `/music/${encodeURIComponent( found.artwork_track_id )}/cover`, server ), { signal: AbortSignal.timeout( 10000 ) } )
	if ( !img.ok || !String( img.headers.get( "content-type" ) ).startsWith( "image/" ) ) return null
	return Buffer.from( await img.arrayBuffer() )
}

async function keep ( file, img ) {
	await fs.promises.mkdir( path.dirname( file ), { recursive: true } )
	await fs.promises.writeFile( file + ".part", img || "" )
	await fs.promises.rename( file + ".part", file )
}

// The cover as a Buffer, or null if there isn't one. Throws if a site can't be
// reached, and then nothing is remembered, so the next try looks again.
async function findCover ( artist, album, folder, server ) {
	const key = crypto.createHash( "sha1" ).update( plain( artist ) + "\n" + plain( album ) ).digest( "hex" )
	const file = path.join( folder, key + ".img" )
	const saved = await fs.promises.stat( file ).catch( function () { return null } )
	if ( saved?.size ) return fs.promises.readFile( file )

	if ( server ) {
		// If Lyrion is off or unreachable, carry on without it.
		const img = await lyrionCover( artist, album, server ).catch( function () { return null } )
		if ( img?.length ) {
			await keep( file, img )
			return img
		}
	}
	if ( saved && Date.now() - saved.mtimeMs < RETRY_AFTER ) return null

	let img = null
	for ( const g of await findAlbums( artist, album ) ) {
		img = await frontCover( g.id )
		if ( img ) break
	}
	await keep( file, img )
	return img
}

module.exports = { findCover, findYear }
