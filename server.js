// Dovkie Tagger: a page on this Mac for dragging albums onto genres.
// It edits the files in ~/Documents/Music. Only listens on this Mac, never on
// the network.
//
//   npm start      then open http://localhost:8090
//
// Settings: MUSIC (the library folder), PORT (default 8090), DATA (where the
// undo history and the covers found online are kept, default ./data), LMS (your
// Lyrion server, such as http://192.168.1.20:9000, to use its covers), GENRES
// (the list of genres, default ./genres.json). They can also go in a file named
// .env.

const http = require( "http" )
const crypto = require( "crypto" )
const fs = require( "fs" )
const os = require( "os" )
const path = require( "path" )
const { execFile } = require( "child_process" )
const { findCover, findYear } = require( "./covers.js" )

try { process.loadEnvFile( path.join( __dirname, ".env" ) ) } catch ( e ) {} // no .env, or Node before 20.12

const ROOT = process.env.MUSIC || path.join( os.homedir(), "Documents", "Music" )
const PORT = +process.env.PORT || 8090
const HERE = __dirname
const DATA = path.resolve( process.env.DATA || path.join( HERE, "data" ) )
const UNDO = path.join( DATA, "undo" )
const COVERS = path.join( DATA, "covers" )
const LMS = process.env.LMS
const YEARS = path.join( DATA, "years" )
const MAX_UNDO = 20
const PUBLIC = path.join( HERE, "public" )
const GENRES_FILE = path.resolve( process.env.GENRES || path.join( HERE, "genres.json" ) )
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" }

// Your genres, read again each time so edits show up when the page is reloaded.
// While the file has a mistake in it, the last good list stays in use.
let goodGenres = []
function readGenres () {
	try {
		const list = JSON.parse( fs.readFileSync( GENRES_FILE, "utf8" ) )
		if ( !Array.isArray( list ) || !list.length || !list.every( function ( g ) { return typeof g === "string" && g.trim() } ) ) {
			throw new Error( "it should be a list of names in quotes" )
		}
		goodGenres = [ ...new Set( list.map( function ( g ) { return g.trim() } ) ) ]
		return { genres: goodGenres }
	} catch ( err ) {
		return { genres: goodGenres, genresError: `Couldn't read genres.json (${err.message}).`
			+ ( goodGenres.length ? " Still using the last list that worked." : "" ) }
	}
}
readGenres()

function python ( args, { binary, input } = {} ) {
	return new Promise( function ( resolve, reject ) {
		const child = execFile( "python3", [ path.join( HERE, "tags.py" ), ...args ],
			{ maxBuffer: 64 * 1024 * 1024, encoding: binary ? "buffer" : "utf8" },
			function ( err, stdout, stderr ) {
				if ( err ) return reject( new Error( String( stderr ).trim().split( "\n" ).pop() || err.message ) )
				resolve( stdout )
			} )
		child.stdin.on( "error", function () {} ) // it stopped before reading everything; its own error says why
		child.stdin.end( input )
	} )
}

// The album list, read once and then kept up to date after each change.
let albums
async function loadAlbums () {
	if ( !albums ) albums = python( [ "scan", ROOT ] ).then( JSON.parse )
	albums.catch( function () { albums = undefined } )
	return albums
}

// Reads the whole music folder again. If that fails, the old list stays.
async function rescan () {
	if ( !fs.existsSync( ROOT ) ) throw new Error( `can't find ${ROOT}` ) // not the same as an empty library
	const list = JSON.parse( await python( [ "scan", ROOT ] ) )
	albums = Promise.resolve( list )
}

// Reads these albums again after a change. Returns just them.
async function refresh ( dirs ) {
	const list = await loadAlbums()
	const known = new Set( list.map( function ( a ) { return a.dir } ) )
	const still = dirs.filter( function ( d ) { return known.has( d ) && fs.existsSync( path.join( ROOT, d ) ) } )
	const updated = still.length ? JSON.parse( await python( [ "album", ROOT, ...still ] ) ) : []
	const byDir = new Map( updated.map( function ( a ) { return [ a.dir, a ] } ) )
	albums = Promise.resolve( list.map( function ( a ) { return byDir.get( a.dir ) || a } ) )
	return updated
}

// Each change leaves a file in the undo folder with what it replaced,
// named by time, so the last name is the newest change.
function undoIds () {
	try {
		return fs.readdirSync( UNDO ).filter( function ( f ) { return /^\d+\.json$/.test( f ) } ).sort().map( function ( f ) { return f.slice( 0, -5 ) } )
	} catch ( e ) {
		return []
	}
}

function newUndoFile () {
	fs.mkdirSync( UNDO, { recursive: true } )
	return path.join( UNDO, Math.max( Date.now(), +( undoIds().pop() || 0 ) + 1 ) + ".json" )
}

function trimUndo () {
	for ( const old of undoIds().slice( 0, -MAX_UNDO ) ) fs.unlinkSync( path.join( UNDO, old + ".json" ) )
}

// The newest change made in this music folder, or null.
function lastChange () {
	for ( const id of undoIds().reverse() ) {
		try {
			const log = JSON.parse( fs.readFileSync( path.join( UNDO, id + ".json" ), "utf8" ) )
			if ( log.root === fs.realpathSync( ROOT ) ) return { id, genre: log.genre, edit: log.edit, crop: log.crop, dirs: log.dirs }
		} catch ( e ) {}
	}
	return null
}

function undoInfo () {
	const last = lastChange()
	if ( !last ) return null
	const n = last.dirs.length
	return { id: last.id, label: last.edit ? `edit of ${last.edit.album}` : last.crop ? `${last.crop.whole ? "new cover" : "crop"} of ${last.crop.album}` : `${last.genre} on ${n} album${n === 1 ? "" : "s"}` }
}

// Changes run one at a time, even from two windows.
let queue = Promise.resolve()
let stopping = false
function oneAtATime ( job ) {
	if ( stopping ) return Promise.reject( new Error( "The tagger is restarting. Try again in a moment." ) )
	const result = queue.then( job )
	queue = result.catch( function () {} )
	return result
}

// Changes whenever a file in the album folder is added, removed or replaced.
async function folderState ( dir ) {
	const folder = path.join( ROOT, dir )
	const names = ( await fs.promises.readdir( folder ) ).sort()
	const stats = await Promise.all( names.map( function ( n ) {
		return fs.promises.stat( path.join( folder, n ) ).catch( function () { return null } )
	} ) )
	return names.map( function ( n, i ) { return `${n} ${stats[i]?.size} ${stats[i]?.mtimeMs}` } ).join( "\n" )
}

// Covers found on disk, looked for again when the album folder changes.
// "npm start" restarts the server when its code changes. A change that's being
// saved finishes first, and its answer gets a moment to reach the page.
process.on( "SIGTERM", function () {
	stopping = true
	queue.then( function () { setTimeout( function () { process.exit( 0 ) }, 200 ) } )
} )

const covers = new Map()
async function localCover ( dir ) {
	const state = await folderState( dir )
	if ( covers.get( dir )?.state !== state ) {
		const img = python( [ "cover", ROOT, dir ], { binary: true } )
		covers.set( dir, { state, img } )
		img.catch( function () { covers.delete( dir ) } )
	}
	return covers.get( dir ).img
}

// The browser keeps the image, but asks each time whether it's still the same.
function sendImage ( req, res, img ) {
	const tag = `"${crypto.createHash( "sha1" ).update( img ).digest( "hex" )}"`
	const headers = { "Cache-Control": "no-cache", "ETag": tag }
	if ( req.headers["if-none-match"] === tag ) {
		res.writeHead( 304, headers )
		return res.end()
	}
	const type = img[0] === 0x89 ? "image/png" : img.subarray( 8, 12 ).toString() === "WEBP" ? "image/webp" : "image/jpeg"
	res.writeHead( 200, { ...headers, "Content-Type": type } )
	res.end( img )
}

function send ( res, status, body, type = "application/json" ) {
	res.writeHead( status, { "Content-Type": type, "Cache-Control": "no-store" } )
	res.end( type === "application/json" ? JSON.stringify( body ) : body )
}

function readJson ( req, limit ) {
	return new Promise( function ( resolve, reject ) {
		const parts = []
		let size = 0
		req.on( "data", function ( c ) {
			parts.push( c )
			size += c.length
			if ( size > limit ) {
				req.destroy()
				reject( new Error( "That's too big to save" ) )
			}
		} )
		req.on( "end", function () {
			try { resolve( JSON.parse( Buffer.concat( parts ).toString() ) ) } catch ( e ) { reject( new Error( "Bad JSON" ) ) }
		} )
	} )
}

http.createServer( async function ( req, res ) {
	// This server changes files, so it only answers pages it served itself:
	// no other host name (stops DNS rebinding), no other website's requests.
	const host = String( req.headers.host || "" ).replace( /:\d+$/, "" )
	if ( ![ "localhost", "127.0.0.1", "[::1]" ].includes( host ) ) return send( res, 421, { error: "Unknown host name" } )
	let url
	try {
		url = new URL( req.url, "http://localhost" )
		decodeURIComponent( url.pathname )
	} catch ( e ) {
		return send( res, 400, { error: "Bad request" } )
	}

	try {
		if ( url.pathname === "/api/albums" && req.method === "GET" ) {
			return send( res, 200, { ...readGenres(), albums: await loadAlbums(), undo: undoInfo() } )
		}

		if ( [ "/api/genre", "/api/undo", "/api/rescan", "/api/edit", "/api/crop" ].includes( url.pathname ) && req.method === "POST" ) {
			const origin = req.headers.origin
			if ( !String( req.headers["content-type"] ).startsWith( "application/json" ) ) return send( res, 415, { error: "Send JSON" } )
			if ( origin && new URL( origin ).hostname !== host ) return send( res, 403, { error: "Wrong origin" } )
			const body = await readJson( req, url.pathname === "/api/crop" ? 64e6 : 1e6 ) // a crop carries pictures
			const { genre, dirs, id } = body

			if ( url.pathname === "/api/rescan" ) {
				return await oneAtATime( async function () {
					await rescan()
					send( res, 200, { ...readGenres(), albums: await loadAlbums(), undo: undoInfo() } )
				} )
			}

			if ( url.pathname === "/api/undo" ) {
				return await oneAtATime( async function () {
					const last = lastChange()
					if ( !last || last.id !== id ) return send( res, 409, { error: "That isn't the latest change any more. Reload the page." } )
					const result = JSON.parse( await python( [ "undo", ROOT, path.join( UNDO, id + ".json" ) ] ) )
					if ( last.edit ) {
						await rescan()
						return send( res, 200, { ...result, edit: true, library: await loadAlbums(), undo: undoInfo() } )
					}
					send( res, 200, { ...result, crop: last.crop, albums: await refresh( last.dirs ), undo: undoInfo() } )
				} )
			}

			// Changes one album's title, artist and year. With "preview", only says where its folder would go.
			if ( url.pathname === "/api/edit" ) {
				const { dir, album, artist, year = "", move, preview } = body
				const ok = function ( s ) { return typeof s === "string" && s.trim() && s.length <= 300 && !/\p{Cc}/u.test( s ) }
				if ( !ok( album ) || !ok( artist ) ) return send( res, 400, { error: "Fill in both the title and the artist" } )
				if ( typeof year !== "string" || !/^([1-9]\d{3})?$/.test( year.trim() ) ) return send( res, 400, { error: "The year should be four digits, like 1977" } )
				if ( !( await loadAlbums() ).some( function ( a ) { return a.dir === dir } ) ) return send( res, 400, { error: "Unknown album" } )
				const want = JSON.stringify( { album: album.trim(), artist: artist.trim(), year: year.trim(), move: !!move } )
				if ( preview ) return send( res, 200, JSON.parse( await python( [ "plan", ROOT, dir, want ] ) ) )
				return await oneAtATime( async function () {
					const file = newUndoFile()
					let result, error
					try {
						result = JSON.parse( await python( [ "edit", ROOT, file, dir, want ] ) )
					} catch ( err ) {
						error = err.message
					}
					trimUndo()
					await rescan()
					send( res, error ? 500 : 200, { ...result, error, library: await loadAlbums(), undo: undoInfo() } )
				} )
			}

			// Saves a cropped cover, made by the page, in one album. Without an "image",
			// the cover only goes into the tracks.
			if ( url.pathname === "/api/crop" ) {
				const { dir, image, embed, width, height } = body
				const size = function ( n ) { return Number.isInteger( n ) && n > 0 && n < 20000 }
				if ( ( typeof image !== "string" && image !== null ) || typeof embed !== "string" || !size( width ) || !size( height ) ) return send( res, 400, { error: "Bad request" } )
				if ( !( await loadAlbums() ).some( function ( a ) { return a.dir === dir } ) ) return send( res, 400, { error: "Unknown album" } )
				return await oneAtATime( async function () {
					const file = newUndoFile()
					let result, error
					try {
						result = JSON.parse( await python( [ "crop", ROOT, file, dir ], { input: JSON.stringify( { image, embed, width, height } ) } ) )
					} catch ( err ) {
						error = err.message
					}
					trimUndo()
					send( res, error ? 500 : 200, { ...result, error, albums: await refresh( [ dir ] ), undo: undoInfo() } )
				} )
			}

			const list = await loadAlbums()
			const known = new Set( list.map( function ( a ) { return a.dir } ) )
			if ( !readGenres().genres.includes( genre ) ) return send( res, 400, { error: "That genre isn't in genres.json" } )
			if ( !Array.isArray( dirs ) || !dirs.length || !dirs.every( function ( d ) { return known.has( d ) } ) ) {
				return send( res, 400, { error: "Unknown album" } )
			}
			return await oneAtATime( async function () {
				const file = newUndoFile()
				let result
				try {
					result = JSON.parse( await python( [ "change", ROOT, file, genre, ...dirs ] ) )
				} catch ( err ) {
					// Some tracks may have changed already: show them as they are, with Undo.
					return send( res, 500, { error: err.message, albums: await refresh( dirs ), undo: undoInfo() } )
				}
				trimUndo()
				send( res, 200, { tracks: result.tracks, albums: await refresh( dirs ), undo: undoInfo() } )
			} )
		}

		// When an album first came out, as a suggestion for the Edit window.
		if ( url.pathname === "/api/year" && req.method === "GET" ) {
			const dir = url.searchParams.get( "dir" )
			const album = ( await loadAlbums() ).find( function ( a ) { return a.dir === dir } )
			if ( !album ) return send( res, 404, { error: "Unknown album" } )
			return send( res, 200, { year: await findYear( album.artist, album.album, YEARS ) } )
		}

		if ( url.pathname === "/cover" && req.method === "GET" ) {
			const dir = url.searchParams.get( "dir" )
			const album = ( await loadAlbums() ).find( function ( a ) { return a.dir === dir } )
			if ( !album ) return send( res, 404, { error: "Unknown album" } )
			let img = await localCover( dir )
			// What the tracks hold, which is the cover Lyrion shows.
			if ( url.searchParams.has( "inner" ) ) {
				const inner = await python( [ "inner", ROOT, dir ], { binary: true } )
				if ( inner.length ) return sendImage( req, res, inner )
				return img.length ? send( res, 200, { none: true } ) : send( res, 404, { error: "No cover" } )
			}
			// The page asks for online covers separately, one at a time, because they can be slow.
			if ( !img.length && url.searchParams.has( "online" ) ) img = await findCover( album.artist, album.album, COVERS, LMS )
			if ( !img?.length ) return send( res, 404, { error: "No cover" } )
			return sendImage( req, res, img )
		}

		if ( req.method === "GET" ) {
			const name = url.pathname === "/" ? "index.html" : url.pathname.slice( 1 )
			if ( !/^[\w.-]+$/.test( name ) ) return send( res, 404, { error: "Not found" } )
			const file = path.join( PUBLIC, name )
			return fs.readFile( file, function ( err, data ) {
				if ( err ) return send( res, 404, { error: "Not found" } )
				send( res, 200, data, TYPES[path.extname( file )] || "application/octet-stream" )
			} )
		}

		send( res, 405, { error: "Method not allowed" } )
	} catch ( err ) {
		send( res, 500, { error: err.message } )
	}
} ).listen( PORT, "127.0.0.1", function () {
	console.log( `Dovkie Tagger on http://localhost:${PORT}, editing ${ROOT}` )
} )
