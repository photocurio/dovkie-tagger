// The window for cropping a cover, and the search for a white border.

// Finds a white border around a cover. Takes an ImageData and answers how many
// pixels to cut from each side. It only suggests: some covers are meant to be
// white, so nothing is cropped until you say so.

const WHITE = 232 // the darkest channel value that still counts as white, as scans are never pure white
const MOST = 0.985 // how much of a line has to be white, to look past specks
const DEEPEST = 0.3 // a "border" deeper than this is probably part of the picture

export function findBorder ( { data, width, height } ) {
	const cut = { top: 0, right: 0, bottom: 0, left: 0 }
	const white = function ( x, y ) {
		const i = ( y * width + x ) * 4
		return data[i + 3] < 16 || Math.min( data[i], data[i + 1], data[i + 2] ) >= WHITE
	}
	// How much of a line is white, counted between the sides already cut.
	// Line 0 is the one at the edge of the picture.
	const whiteness = function ( side, line ) {
		const across = side === "top" || side === "bottom"
		const at = side === "top" || side === "left" ? line : ( across ? height : width ) - 1 - line
		const from = across ? cut.left : cut.top
		const to = across ? width - cut.right : height - cut.bottom
		let n = 0
		for ( let i = from; i < to; i++ ) n += across ? white( i, at ) : white( at, i )
		return n / ( to - from )
	}
	const deep = Math.floor( Math.min( width, height ) * DEEPEST )
	// Twice, because corners look cleaner once the other sides are cut.
	for ( let pass = 0; pass < 2; pass++ ) {
		for ( const side in cut ) while ( cut[side] <= deep && whiteness( side, cut[side] ) >= MOST ) cut[side]++
	}
	if ( Math.max( cut.top, cut.right, cut.bottom, cut.left ) > deep ) return { top: 0, right: 0, bottom: 0, left: 0 }
	for ( const side in cut ) {
		if ( !cut[side] ) continue
		// Next to a picture, the first line or two are a blur of it and the border.
		if ( whiteness( side, cut[side] ) < 0.5 ) {
			cut[side] += Math.max( 1, Math.round( width / 500 ) )
			continue
		}
		// Next to lettering, step back to clear its thin tops, if they're near.
		const near = Math.max( 0, cut[side] - Math.ceil( height / 25 ) )
		let line = cut[side]
		while ( line > near && whiteness( side, line - 1 ) < 0.999 ) line--
		if ( line > near ) cut[side] = Math.max( 0, line - 1 )
	}
	return cut
}

const NONE = { top: 0, right: 0, bottom: 0, left: 0 }
const EMBED = 1400 // the longest side of the copy that goes into every track

const dialog = document.getElementById( "crop" )
const whole = document.getElementById( "crop-whole" )
const box = document.getElementById( "crop-box" )
const preview = document.getElementById( "crop-preview" )
const note = document.getElementById( "crop-note" )
const buttons = Object.fromEntries( [ "find", "all", "cancel", "save" ].map( function ( n ) { return [ n, document.getElementById( "crop-" + n ) ] } ) )

let cut = NONE
let png = false // whether the cover is a PNG, which it then stays
let saveCrop = null
let busy = false
let opened = 0

function say ( text, problem ) {
	note.textContent = text
	note.classList.toggle( "problem", !!problem )
}

function size () {
	return { width: whole.width - cut.left - cut.right, height: whole.height - cut.top - cut.bottom }
}

// The cropped cover, no larger than "longest" on either side.
function draw ( canvas, longest ) {
	const { width, height } = size()
	const scale = Math.min( 1, longest / Math.max( width, height ) )
	canvas.width = Math.max( 1, Math.round( width * scale ) )
	canvas.height = Math.max( 1, Math.round( height * scale ) )
	const c = canvas.getContext( "2d" )
	c.imageSmoothingQuality = "high"
	c.drawImage( whole, cut.left, cut.top, width, height, 0, 0, canvas.width, canvas.height )
	return canvas
}

function show () {
	const { width, height } = size()
	box.style.inset = [ cut.top / whole.height, cut.right / whole.width, cut.bottom / whole.height, cut.left / whole.width ]
		.map( function ( n ) { return n * 100 + "%" } ).join( " " )
	draw( preview, 400 )
	document.getElementById( "crop-size" ).textContent = `${width} × ${height} pixels`
	buttons.save.disabled = busy || !Object.values( cut ).some( Boolean )
	buttons.find.disabled = buttons.all.disabled = buttons.cancel.disabled = busy
}

// Moves one side to cut off this many pixels, always leaving some picture.
function setSide ( side, n ) {
	const other = { top: "bottom", bottom: "top", left: "right", right: "left" }[side]
	const length = side === "top" || side === "bottom" ? whole.height : whole.width
	cut = { ...cut, [side]: Math.max( 0, Math.min( Math.round( n ), length - cut[other] - Math.ceil( length / 10 ) ) ) }
}

function find () {
	cut = findBorder( whole.getContext( "2d" ).getImageData( 0, 0, whole.width, whole.height ) )
	say( Object.values( cut ).some( Boolean )
		? "Found a white border. Drag the edges to adjust it, or use the arrow keys on an edge."
		: "No white border found. Drag the edges to crop it yourself." )
	show()
}

// Shows the cover at this address. "save" gets the cropped pictures.
export async function openCropper ( address, save ) {
	const ask = ++opened
	const res = await fetch( address ).catch( function () { return null } )
	const blob = res?.ok ? await res.blob() : null
	const image = blob && await createImageBitmap( blob ).catch( function () { return null } )
	if ( ask !== opened || dialog.open ) return
	saveCrop = save
	png = blob?.type === "image/png"
	whole.width = image?.width || 1
	whole.height = image?.height || 1
	cut = NONE
	dialog.showModal()
	if ( !image ) {
		show()
		buttons.find.disabled = buttons.all.disabled = true
		return say( "Couldn't open this cover.", true )
	}
	whole.getContext( "2d", { willReadFrequently: true } ).drawImage( image, 0, 0 )
	find()
}

box.addEventListener( "pointerdown", function ( e ) {
	const sides = e.target.dataset.sides?.split( " " )
	if ( !sides || busy ) return
	e.preventDefault()
	e.target.focus()
	e.target.setPointerCapture( e.pointerId )
	const from = { x: e.clientX, y: e.clientY, cut }
	const area = whole.getBoundingClientRect()
	const scale = whole.width / area.width
	const drag = function ( e ) {
		const x = ( e.clientX - from.x ) * scale, y = ( e.clientY - from.y ) * scale
		const moved = { top: y, bottom: -y, left: x, right: -x }
		for ( const side of sides ) setSide( side, from.cut[side] + moved[side] )
		show()
	}
	const stop = function () {
		e.target.removeEventListener( "pointermove", drag )
		e.target.removeEventListener( "lostpointercapture", stop )
	}
	e.target.addEventListener( "pointermove", drag )
	e.target.addEventListener( "lostpointercapture", stop )
} )

// Arrow keys move an edge one pixel, or ten with Shift.
box.addEventListener( "keydown", function ( e ) {
	const step = { ArrowUp: [ 0, -1 ], ArrowDown: [ 0, 1 ], ArrowLeft: [ -1, 0 ], ArrowRight: [ 1, 0 ] }[e.key]
	if ( !step || busy || !e.target.dataset.sides ) return
	e.preventDefault()
	const [ x, y ] = step.map( function ( n ) { return n * ( e.shiftKey ? 10 : 1 ) } )
	const moved = { top: y, bottom: -y, left: x, right: -x }
	for ( const side of e.target.dataset.sides.split( " " ) ) setSide( side, cut[side] + moved[side] )
	show()
} )

// How different two pictures look, from 0 to 255, whatever their sizes.
export async function difference ( ...pictures ) {
	const [ a, b ] = await Promise.all( pictures.map( async function ( p ) {
		const canvas = Object.assign( document.createElement( "canvas" ), { width: 16, height: 16 } )
		const c = canvas.getContext( "2d" )
		c.imageSmoothingQuality = "high"
		c.drawImage( await createImageBitmap( p ), 0, 0, 16, 16 )
		return c.getImageData( 0, 0, 16, 16 ).data
	} ) )
	return a.reduce( function ( sum, v, i ) { return sum + Math.abs( v - b[i] ) }, 0 ) / ( 16 * 16 * 3 )
}

// The uncropped cover at this address, ready to go into the tracks.
export async function wholeCover ( address ) {
	const blob = await ( await fetch( address ) ).blob()
	const image = await createImageBitmap( blob )
	const scale = Math.min( 1, EMBED / Math.max( image.width, image.height ) )
	const canvas = Object.assign( document.createElement( "canvas" ), { width: Math.round( image.width * scale ), height: Math.round( image.height * scale ) } )
	const c = canvas.getContext( "2d" )
	c.imageSmoothingQuality = "high"
	c.drawImage( image, 0, 0, canvas.width, canvas.height )
	return { image: null, embed: encode( canvas, "image/jpeg" ), width: canvas.width, height: canvas.height }
}

// The picture as base64, without the "data:" part.
function encode ( canvas, type ) {
	if ( type === "image/jpeg" ) { // it has no see-through parts, so put white behind them
		const c = canvas.getContext( "2d" )
		c.globalCompositeOperation = "destination-over"
		c.fillStyle = "#fff"
		c.fillRect( 0, 0, canvas.width, canvas.height )
	}
	return canvas.toDataURL( type, 0.95 ).split( "," )[1]
}

buttons.find.addEventListener( "click", find )
buttons.all.addEventListener( "click", function () {
	cut = NONE
	say( "Drag the edges to crop it yourself." )
	show()
} )
buttons.cancel.addEventListener( "click", function () { dialog.close() } )
dialog.addEventListener( "cancel", function ( e ) { if ( busy ) e.preventDefault() } )

buttons.save.addEventListener( "click", async function () {
	if ( busy ) return
	busy = true
	say( "Saving…" )
	show()
	try {
		const image = encode( draw( document.createElement( "canvas" ), Infinity ), png ? "image/png" : "image/jpeg" )
		const small = draw( document.createElement( "canvas" ), EMBED )
		await saveCrop( { image, embed: encode( small, "image/jpeg" ), width: small.width, height: small.height } )
		busy = false
		dialog.close()
	} catch ( err ) {
		busy = false
		say( "Couldn't save: " + err.message, true )
		show()
	}
} )
