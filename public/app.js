// The Dovkie Tagger page. Albums come from /api/albums; dropping them on a
// genre (or selecting them and clicking a genre) posts to /api/genre, which
// writes the genre into every track of those albums.

import { openCropper, wholeCover, difference } from "/crop.js"

let GENRES = []
let albums = []
const selected = new Set()
let dragged = []
let saving = false
let undo = null // the last change, if it can be undone: { id, label }

const zones = document.getElementById( "genres" )
const list = document.getElementById( "albums" )
const status = document.getElementById( "status" )
const undoButton = document.getElementById( "undo" )
const rescanButton = document.getElementById( "rescan" )

function esc ( s ) {
	return String( s ?? "" ).replace( /[&<>"']/g, function ( c ) {
		return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
	} )
}

function cmp ( a, b ) {
	const strip = function ( s ) { return String( s || "" ).replace( /^[^\p{L}\p{N}]+/u, "" ).replace( /^(the|a|an) /i, "" ) }
	return strip( a ).localeCompare( strip( b ), undefined, { sensitivity: "base", numeric: true } )
}

// Which heading an album goes under. Problems first, then your genres.
const NONE = "No genre", MIXED = "Mixed genres", OTHER = "Not in your list"
const HINTS = {
	[NONE]: "no genre on any track",
	[MIXED]: "tracks disagree",
	[OTHER]: "a genre that isn't in genres.json",
}

function groupOf ( album ) {
	const named = album.genres.filter( Boolean )
	if ( !named.length ) return NONE
	if ( album.genres.length > 1 ) return MIXED
	return GENRES.includes( named[0] ) ? named[0] : OTHER
}

// The year, standing out if Lyrion won't have a single one for the album.
function yearLine ( a ) {
	const problem = a.years.length > 1 ? "Mixed years: " + a.years.join( ", " )
		: !a.year ? "No year"
		: !a.years.length ? `${a.year} (folder only)` : ""
	return `<span class="year${problem ? " missing" : ""}" title="${esc( problem )}">${esc( problem || a.year )}</span>`
}

function card ( a ) {
	const g = groupOf( a )
	const note = g === MIXED ? a.genres.map( function ( x ) { return x || "none" } ).join( " / " )
		: g === OTHER ? a.genres[0] : ""
	return `<div class="card${selected.has( a.dir ) ? " selected" : ""}" draggable="true" data-dir="${esc( a.dir )}">
		${online.get( a.dir ) === "" ? `<div class="noimg"></div>`
			: `<img loading="lazy" src="${online.get( a.dir ) || coverAddress( a.dir )}" alt="">`}
		<span class="title">${esc( a.album )}</span>
		<button class="artist" data-artist="${esc( a.artist )}">${esc( a.artist )}</button>
		${yearLine( a )}
		<button class="edit" data-edit="${esc( a.dir )}" aria-label="Edit ${esc( a.album )}">Edit</button>
		${note ? `<span class="genre">${esc( note )}</span>` : ""}
	</div>`
}

// The address changes when the cover does, so the page loads it afresh.
const recropped = new Map()
function coverAddress ( dir ) {
	return `/cover?scan=${scans}.${recropped.get( dir ) || 0}&dir=${encodeURIComponent( dir )}`
}
function coverChanged ( dir ) {
	recropped.set( dir, ( recropped.get( dir ) || 0 ) + 1 )
	online.delete( dir )
}

function render () {
	const groups = new Map()
	for ( const name of [ NONE, MIXED, OTHER, ...GENRES ] ) groups.set( name, [] )
	for ( const a of albums ) groups.get( groupOf( a ) ).push( a )

	list.innerHTML = [ ...groups ].filter( function ( [ , items ] ) { return items.length } ).map( function ( [ name, items ] ) {
		items.sort( function ( a, b ) { return cmp( a.artist, b.artist ) || cmp( a.sortYear || "9999", b.sortYear || "9999" ) || cmp( a.album, b.album ) } )
		return `<h2>${esc( name )} <small>${items.length}</small>${HINTS[name] ? `<span class="hint">${HINTS[name]}</span>` : ""}</h2>
			<div class="grid">${items.map( card ).join( "" )}</div>
			<hr>`
	} ).join( "" )

	zones.innerHTML = `<p class="label">Genres</p>` + GENRES.map( function ( g ) {
		return `<button class="zone" data-genre="${esc( g )}" ${saving ? "disabled" : ""}>
			<span>${esc( g )}</span><small>${groups.get( g ).length}</small></button>`
	} ).join( "" ) + `<p class="selection">${selected.size
		? `${selected.size} selected · <button id="clear">Clear</button>`
		: "Nothing selected"}</p>`

	undoButton.hidden = !undo
	undoButton.disabled = saving
	rescanButton.disabled = saving
	if ( undo ) undoButton.textContent = `Undo ${undo.label}`
}

function count ( n, word ) {
	return `${n} ${word}${n === 1 ? "" : "s"}`
}

// Posts a change, then shows the albums as they are now.
async function post ( url, data ) {
	const res = await fetch( url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify( data ),
	} )
	const body = await res.json()
	if ( body.albums ) {
		const byDir = new Map( body.albums.map( function ( a ) { return [ a.dir, a ] } ) )
		albums = albums.map( function ( a ) { return byDir.get( a.dir ) || a } )
		undo = body.undo
	}
	if ( body.library ) showLibrary( body )
	if ( !res.ok ) throw new Error( body.error || res.statusText )
	return body
}

// Takes in a freshly read library.
function showLibrary ( body ) {
	albums = body.library
	undo = body.undo
	const now = new Set( albums.map( function ( a ) { return a.dir } ) )
	for ( const d of selected ) if ( !now.has( d ) ) selected.delete( d )
}

async function apply ( genre, dirs ) {
	if ( saving || !dirs.length ) return
	saving = true
	const n = count( dirs.length, "album" )
	status.textContent = `Setting ${genre} on ${n}…`
	render()
	try {
		const body = await post( "/api/genre", { genre, dirs } )
		selected.clear()
		status.textContent = `Set ${genre} on ${n} (${count( body.tracks, "track" )}).`
	} catch ( err ) {
		status.textContent = "Couldn't save: " + err.message
	}
	saving = false
	render()
}

undoButton.addEventListener( "click", async function () {
	if ( saving || !undo ) return
	saving = true
	status.textContent = "Undoing…"
	render()
	try {
		const body = await post( "/api/undo", { id: undo.id } )
		if ( body.crop ) for ( const a of body.albums ) coverChanged( a.dir )
		status.textContent = body.crop ? `Put back the old cover of ${body.crop.album}.`
				+ ( body.skipped ? ` Left ${count( body.skipped, "track" )} alone, changed or moved since.` : "" )
				+ ( body.failed ? ` Couldn't change ${count( body.failed, "file" )}: ${body.error}` : "" )
			: body.edit ? "Put back the old title, artist, year and folder."
				+ ( body.skipped ? ` Left ${count( body.skipped, "track" )} alone, changed or moved since.` : "" )
				+ ( body.failed ? ` Couldn't change ${count( body.failed, "track" )}: ${body.error}` : "" )
			: `Put back the old genres on ${count( body.restored, "track" )}.`
			+ ( body.skipped ? ` Left ${count( body.skipped, "track" )} alone, changed or moved since.` : "" )
			+ ( body.failed ? ` Couldn't change ${count( body.failed, "track" )}: ${body.error}` : "" )
	} catch ( err ) {
		status.textContent = "Couldn't undo: " + err.message
	}
	saving = false
	render()
} )

// Reads the music folder again, and says what's different.
let scans = 0 // part of each cover's address, so a re-scan loads them afresh
rescanButton.addEventListener( "click", async function () {
	if ( saving ) return
	saving = true
	status.textContent = "Re-scanning your Music folder…"
	render()
	try {
		const res = await fetch( "/api/rescan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" } )
		const body = await res.json()
		if ( !res.ok ) throw new Error( body.error || res.statusText )
		const before = new Map( albums.map( function ( a ) { return [ a.dir, JSON.stringify( a ) ] } ) )
		const now = new Set( body.albums.map( function ( a ) { return a.dir } ) )
		const added = body.albums.filter( function ( a ) { return !before.has( a.dir ) } ).length
		const removed = albums.filter( function ( a ) { return !now.has( a.dir ) } ).length
		const changed = body.albums.filter( function ( a ) { return before.has( a.dir ) && before.get( a.dir ) !== JSON.stringify( a ) } ).length
		GENRES = body.genres
		albums = body.albums
		undo = body.undo
		for ( const d of selected ) if ( !now.has( d ) ) selected.delete( d )
		online.clear()
		scans++
		const news = [ added && `${added} added`, removed && `${removed} removed`, changed && `${changed} changed` ].filter( Boolean )
		status.textContent = body.genresError || `Re-scanned ${count( albums.length, "album" )}: ${news.join( ", " ) || "nothing new"}.`
	} catch ( err ) {
		status.textContent = "Couldn't re-scan: " + err.message
	}
	saving = false
	render()
} )

// Editing one album's title, artist and year.
const dialog = document.getElementById( "edit" )
const form = dialog.querySelector( "form" )
const folderNote = document.getElementById( "edit-folder" )
let editing = null
const DIFFERENT = 8 // how far apart two covers are, out of 255, before they count as different
let asked = 0
let moveChosen = false // whether you've clicked the folder box yourself

function openEditor ( dir ) {
	editing = albums.find( function ( a ) { return a.dir === dir } )
	if ( !editing || saving ) return
	form.album.value = editing.album
	form.artist.value = editing.artist
	form.year.value = editing.year
	form.move.checked = true
	moveChosen = false
	suggestYear( editing )
	showCover()
	document.getElementById( "artists" ).innerHTML = [ ...new Set( albums.map( function ( a ) { return a.artist } ) ) ].sort( cmp )
		.map( function ( a ) { return `<option value="${esc( a )}">` } ).join( "" )
	dialog.showModal()
	previewFolder()
}

// Lyrion shows the cover inside the tracks before an image in the folder, so
// swapping the image alone changes nothing there. This says when they differ.
const innerRow = document.getElementById( "edit-inner" )
const innerImage = innerRow.querySelector( "img" )
let checked = 0
async function checkInner ( album ) {
	const ask = ++checked
	innerRow.hidden = true
	const res = await fetch( coverAddress( album.dir ) + "&inner" ).catch( function () { return null } )
	if ( !res?.ok ) return
	const inner = res.headers.get( "content-type" ).startsWith( "image/" ) ? await res.blob() : null
	const apart = inner && await difference( coverImage, inner ).catch( function () { return 0 } )
	if ( ask !== checked || editing !== album || ( inner && apart < DIFFERENT ) ) return
	URL.revokeObjectURL( innerImage.src )
	innerImage.hidden = !inner
	if ( inner ) innerImage.src = URL.createObjectURL( inner )
	innerRow.querySelector( "span" ).textContent = inner
		? "The tracks still hold this cover, and Lyrion shows that one."
		: "This cover isn't inside the tracks, so Lyrion may show another one."
	innerRow.hidden = false
}

document.getElementById( "edit-embed" ).addEventListener( "click", async function () {
	if ( saving ) return
	const album = editing
	const button = this
	button.disabled = true
	try {
		await saveCover( album, await wholeCover( coverImage.src ), "Put the cover into" )
	} catch ( err ) {
		innerRow.querySelector( "span" ).textContent = "Couldn't save: " + err.message
	}
	button.disabled = false
} )

// Saves a cover, then shows it as it is now, even if that stopped halfway.
async function saveCover ( album, cover, did ) {
	if ( saving ) throw new Error( "another change is being saved" )
	saving = true
	try {
		const body = await post( "/api/crop", { dir: album.dir, ...cover } )
		status.textContent = `${did} ${album.album} (${count( body.tracks, "track" )}${body.image ? " and the image in its folder" : ""}).`
	} finally {
		saving = false
		coverChanged( album.dir )
		render()
		editing = albums.find( function ( a ) { return a.dir === editing?.dir } ) || editing
		if ( editing?.dir === album.dir ) showCover()
	}
}

// The album's cover, with a button to crop it. Hidden if there's no cover.
const coverRow = document.getElementById( "edit-cover" )
const coverImage = coverRow.querySelector( "img" )
coverImage.addEventListener( "load", function () {
	coverRow.hidden = false
	checkInner( editing )
} )
function showCover () {
	coverRow.hidden = innerRow.hidden = true
	coverImage.src = coverAddress( editing.dir ) + "&online"
}

document.getElementById( "edit-crop" ).addEventListener( "click", function () {
	const album = editing
	openCropper( coverImage.src, function ( crop ) { return saveCover( album, crop, "Cropped the cover of" ) } )
} )

// Says when the album first came out, if that isn't the year it has.
const yearNote = document.getElementById( "edit-year" )
async function suggestYear ( album ) {
	const mixed = album.years.length > 1 ? `Its tracks say ${album.years.join( ", " )}. Leave this empty to keep them. ` : ""
	yearNote.textContent = mixed
	const res = await fetch( "/api/year?dir=" + encodeURIComponent( album.dir ) ).catch( function () { return null } )
	const year = res?.ok && ( await res.json() ).year
	if ( editing !== album || !year || year === album.year ) return
	yearNote.textContent = mixed + `MusicBrainz says it first came out in ${year}. `
	yearNote.append( Object.assign( document.createElement( "button" ), { type: "button", textContent: "Use " + year, onclick: function () {
		form.year.value = year
		form.year.dispatchEvent( new Event( "input", { bubbles: true } ) )
	} } ) )
}

// Shows where the folder would go, or why it can't.
async function previewFolder () {
	const ask = ++asked
	const save = document.getElementById( "edit-save" )
	const show = function ( text, problem ) {
		if ( ask !== asked ) return
		folderNote.textContent = text
		folderNote.classList.toggle( "problem", !!problem )
		save.disabled = !!problem
	}
	if ( !form.album.value.trim() || !form.artist.value.trim() ) return show( "Fill in both the title and the artist.", true )
	if ( !form.year.validity.valid ) return show( "The year should be four digits, like 1977.", true )
	if ( !form.move.checked ) return show( `The folder stays at ${editing.dir}` )
	try {
		const { folder } = await post( "/api/edit", { dir: editing.dir, album: form.album.value, artist: form.artist.value, year: form.year.value, preview: true } )
		show( folder ? `${editing.dir} → ${folder}` : `The folder stays at ${editing.dir}` )
	} catch ( err ) {
		show( "Can't move the folder: " + err.message.replace( /^ValueError: /, "" ), true )
	}
}

let typing
form.addEventListener( "input", function ( e ) {
	// A new year alone isn't a reason to move the folder, unless you say so.
	if ( e.target === form.move ) moveChosen = true
	if ( !moveChosen ) {
		const renamed = form.album.value.trim() !== editing.album || form.artist.value.trim() !== editing.artist
		form.move.checked = renamed || form.year.value.trim() === editing.year
	}
	clearTimeout( typing )
	asked++ // forget an answer about what was typed before
	document.getElementById( "edit-save" ).disabled = true
	typing = setTimeout( previewFolder, 250 )
} )
document.getElementById( "edit-cancel" ).addEventListener( "click", function () { dialog.close() } )

form.addEventListener( "submit", async function ( e ) {
	e.preventDefault()
	if ( saving ) return
	const want = { dir: editing.dir, album: form.album.value, artist: form.artist.value, year: form.year.value, move: form.move.checked }
	saving = true
	dialog.close()
	status.textContent = `Saving ${want.album}…`
	render()
	try {
		const body = await post( "/api/edit", want )
		status.textContent = body.tracks || body.dir !== want.dir
			? `Saved ${want.album}` + ( body.tracks ? ` (${count( body.tracks, "track" )})` : "" ) + ( body.dir !== want.dir ? `, now in ${body.dir}.` : "." )
			: "Nothing to change."
	} catch ( err ) {
		status.textContent = "Couldn't save: " + err.message
	}
	saving = false
	render()
} )

// Selecting: click a card to toggle it; click an artist to select all of
// their albums (or clear them, if they're all selected already).
list.addEventListener( "click", function ( e ) {
	const edit = e.target.closest( "[data-edit]" )
	if ( edit ) return openEditor( edit.dataset.edit )
	const artist = e.target.closest( "[data-artist]" )
	if ( artist ) {
		const dirs = albums.filter( function ( a ) { return a.artist === artist.dataset.artist } ).map( function ( a ) { return a.dir } )
		const all = dirs.every( function ( d ) { return selected.has( d ) } )
		for ( const d of dirs ) all ? selected.delete( d ) : selected.add( d )
		return render()
	}
	const c = e.target.closest( ".card" )
	if ( !c ) return
	selected.has( c.dataset.dir ) ? selected.delete( c.dataset.dir ) : selected.add( c.dataset.dir )
	render()
} )

zones.addEventListener( "click", function ( e ) {
	if ( e.target.closest( "#clear" ) ) {
		selected.clear()
		return render()
	}
	const z = e.target.closest( ".zone" )
	if ( z ) apply( z.dataset.genre, [ ...selected ] )
} )

// Dragging: a selected card drags the whole selection; any other card
// drags just itself.
list.addEventListener( "dragstart", function ( e ) {
	const c = e.target.closest( ".card" )
	if ( !c ) return
	dragged = selected.has( c.dataset.dir ) ? [ ...selected ] : [ c.dataset.dir ]
	e.dataTransfer.setData( "text/plain", dragged.join( "\n" ) )
	e.dataTransfer.effectAllowed = "move"
	for ( const d of dragged ) list.querySelector( `.card[data-dir="${CSS.escape( d )}"]` )?.classList.add( "dragging" )
} )
list.addEventListener( "dragend", function () {
	for ( const c of list.querySelectorAll( ".dragging" ) ) c.classList.remove( "dragging" )
} )
zones.addEventListener( "dragover", function ( e ) {
	const z = e.target.closest( ".zone" )
	if ( !z || saving ) return
	e.preventDefault()
	z.classList.add( "over" )
} )
zones.addEventListener( "dragleave", function ( e ) {
	e.target.closest( ".zone" )?.classList.remove( "over" )
} )
zones.addEventListener( "drop", function ( e ) {
	const z = e.target.closest( ".zone" )
	if ( !z ) return
	e.preventDefault()
	z.classList.remove( "over" )
	apply( z.dataset.genre, dragged )
} )

// Albums without a cover show a plain square while one is looked up online,
// one album at a time. "online" remembers the answers: an image address, or ""
// for none.
const online = new Map()
const wanted = []
let looking = false

document.addEventListener( "error", function ( e ) {
	if ( e.target.tagName !== "IMG" || !e.target.closest( ".card" ) ) return
	const dir = e.target.closest( ".card" ).dataset.dir
	e.target.replaceWith( Object.assign( document.createElement( "div" ), { className: "noimg" } ) )
	if ( !online.has( dir ) && !wanted.includes( dir ) ) {
		wanted.push( dir )
		lookOnline()
	}
}, true )

async function lookOnline () {
	if ( looking ) return
	looking = true
	while ( wanted.length ) {
		const dir = wanted[0]
		let src = ""
		try {
			const res = await fetch( "/cover?online&dir=" + encodeURIComponent( dir ) )
			if ( res.ok ) src = URL.createObjectURL( await res.blob() )
		} catch ( err ) {}
		online.set( dir, src )
		wanted.shift()
		const square = src && list.querySelector( `.card[data-dir="${CSS.escape( dir )}"] .noimg` )
		if ( square ) square.replaceWith( Object.assign( document.createElement( "img" ), { src, alt: "" } ) )
	}
	looking = false
}

async function start () {
	try {
		const res = await fetch( "/api/albums" )
		const body = await res.json()
		if ( !res.ok ) throw new Error( body.error || res.statusText )
		GENRES = body.genres
		albums = body.albums
		undo = body.undo
		if ( body.genresError ) status.textContent = body.genresError
		render()
	} catch ( err ) {
		list.innerHTML = `<p class="sub">Couldn't read your library: ${esc( err.message )}</p>`
	}
}

start()
