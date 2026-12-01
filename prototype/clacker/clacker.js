import {
	createPageReporter,
	hasPage,
	sequencePage,
	spinFacePage,
	spinShownPage,
	swipeShownPage
} from '../pages.js';
import { loosenessAt, movingTravel } from '../rolodex.js';
import { TICK_DEGREES, completedTicks, hingeAngle } from '../swipePhysics.js';
import { createBounces } from './bounces.js';
import { createSwipe } from './swipe.js';
import { createSpin } from './spin.js';
import { createDrawing } from './drawing.js';

const SLOW_MO_FACTOR = 0.2; // ?debug slow-mo slows inertia and the seat by this much.

// The gesture each mode takes. The clacker's aria-label puts the calling code's name for the tab before it.
const GESTURE_HINTS = {
	vertical: 'swipe up or down',
	horizontal: 'swipe left or right',
	spin: 'spin'
};

const debugParam = new URLSearchParams(location.search).get('debug');
const debugPanel = debugParam !== null && debugParam !== 'false' ? document.querySelector('.debug') : null;
const debugFields = debugPanel
	? Object.fromEntries([...debugPanel.querySelectorAll('[data-debug]')].map((el) => [el.dataset.debug, el]))
	: {};

/*
	Travel is how far the swipe has turned flaps over the hinge since it
	started, in degrees. A caught swipe starts at the hinge angle it was
	caught at, and any other swipe at 0. It's signed so one number covers both
	directions: positive is forward (swipe down or left), negative is backward
	(swipe up or right). It's unwrapped, so 360 is two forward ticks, and the
	hinge angle and completed ticks are both worked out from it. `page` is the
	current page. It only changes when a swipe settles or is caught, or a spin
	seats. Until then travelPage() adds the ticks completed so far.
*/
const state = {
	mode: 'vertical',
	page: 0,
	phase: 'idle', // idle | dragging | inertia, and spin-down | seating on the spin tab
	travel: 0,
	velocity: 0, // °/ms, forward positive
	target: 0, // The travel inertia settles on, a whole number of ticks.
	inertia: null, // { start, velocity, releaseLooseness, coasts, frictionScale, durationMs, elapsedMs, fall }
	heldLooseness: null, // { page, forward, looseness } for the tick in progress, see holdTickLooseness.
	releaseSpeed: 0, // px/ms, the last swipe's release speed, for the ?debug panel.
	spinAngle: 0,
	spinVelocity: 0, // °/ms, clockwise positive
	spinDown: null, // { start, velocity, elapsedMs, handoverMs, limit, hitMs }
	spinDetent: 0 // The detent the seat pulls towards.
};

const bounces = []; // { half, clackedIndex, offset, velocity, rebound, grabbed }, see bounces.js.
const lastEvents = { shown: null, current: null }; // For the ?debug panel.

/*
	Everything the clacker holds, in one object the clacker/ files share. It's
	the page's one clacker, until DAI-64 gives each clacker its own state.
*/
const clacker = {
	element: null, // Set by createClacker.
	state,
	sequence: null, // { pageCount, circular, pageContent } from the calling code, see load.
	reporter: null, // Tells the calling code about page events. render() feeds it each frame.
	pointer: null, // The drag in progress, or null.
	bounces,
	lastEvents
};

let slowMo = false; // Only the ?debug panel can turn this on.

// How fast motion the clacker drives itself runs: 1 normally, SLOW_MO_FACTOR in slow-mo.
function timeScale() {
	if (slowMo) {
		return SLOW_MO_FACTOR;
	} else {
		return 1;
	}
}

/*
	Run `onFrame(frameMs)` once per frame, just before the browser paints, for
	as long as it returns true. frameMs is the time since the last frame,
	scaled by timeScale(), so slow-mo slows everything the clacker drives
	itself. Inertia, bounces and spin each run on one of these.

	requestAnimationFrame(step) asks the browser to call step once, for the
	next frame. While onFrame says it's still moving, step asks for the frame
	after. That isn't recursion: each step returns before the next frame
	comes. What moves lives in state, and step only keeps the time of the
	last frame.

	Returns the loop: `running` says whether it's still going, and stop()
	cancels the next frame.
*/
function startFrameLoop(onFrame) {
	const loop = { running: true, stop: null };
	let lastFrame = performance.now();
	let frameRequest = null;
	const step = (now) => {
		const frameMs = (now - lastFrame) * timeScale();
		lastFrame = now;
		loop.running = onFrame(frameMs);
		if (loop.running) frameRequest = requestAnimationFrame(step);
	};
	loop.stop = () => {
		cancelAnimationFrame(frameRequest);
		loop.running = false;
	};
	frameRequest = requestAnimationFrame(step);
	return loop;
}

// Each file in clacker/ looks after one job, such as the swipe or the bounces, and exports a factory
// function that sets it up. They're set up here, and each is handed the functions it calls from the others.
const { clack, grabBounces } = createBounces(clacker, { render, startFrameLoop });
const { startSwipe, dragSwipe, releaseSwipe, stopInertia, settle, tickLooseness } = createSwipe(clacker, {
	render,
	startFrameLoop,
	clack,
	grabBounces,
	travelPage,
	drawnHingeAngle
});
const { startSpin, dragSpin, releaseSpin, stopSpinMotion, resetSpin, spinHeading, seatDetent } =
	createSpin(clacker, { render, startFrameLoop });
const { renderFlaps, flapsBackToFront } =
	createDrawing(clacker, { facePage, drawnHingeAngle, tickLooseness, pageAt });

// The content of the page at an unbounded page index, or null past a limit, where there's no page.
function pageAt(index) {
	if (hasPage(index, clacker.sequence)) {
		return clacker.sequence.pageContent(sequencePage(index, clacker.sequence));
	} else {
		return null;
	}
}

// The page travel has reached, counting the ticks completed in the current swipe. The fan is painted from it.
function travelPage() {
	return state.page + completedTicks(state.travel);
}

// See Shown page in GLOSSARY.md.
function shownPage() {
	if (state.mode === 'spin') {
		return spinShownPage(state.spinAngle, seatDetent());
	} else {
		return swipeShownPage(state.page, movingTravel(state.inertia, state.travel));
	}
}

// The page the fan is painted from. Nothing ticks on the spin tab, so there the face shows the shown page,
// or the next one along while the spin has a heading.
function facePage() {
	if (state.mode === 'spin') {
		return spinFacePage(shownPage(), spinHeading(), clacker.sequence);
	} else {
		return travelPage();
	}
}

// The moving flap's hinge angle where it's drawn, which can be ahead of travel as it falls.
function drawnHingeAngle() {
	return movingTravel(state.inertia, state.travel) - completedTicks(state.travel) * TICK_DEGREES;
}

// Pointer wiring

// Until the first load() there are no pages, so the clacker ignores input, just as render() draws nothing.
function pressPointer(event) {
	if (clacker.pointer || event.button !== 0 || !clacker.sequence) {
		return;
	}
	clacker.element.setPointerCapture(event.pointerId);
	if (state.mode === 'spin') startSpin(event);
	else startSwipe(event);
	render();
}

// A pointer moving drags the spin or the swipe it started. Any other pointer is ignored.
function movePointer(event) {
	if (!clacker.pointer || event.pointerId !== clacker.pointer.id) {
		return;
	}
	if (state.mode === 'spin') dragSpin(event);
	else dragSwipe(event);
	render();
}

// A pointer lifting or being cancelled releases the drag, and a spin or a swipe handles its own release.
function endPointer(event) {
	if (!clacker.pointer || event.pointerId !== clacker.pointer.id) {
		return;
	}
	if (state.mode === 'spin') releaseSpin(event);
	else releaseSwipe(event);
	render();
}

// The calling code's API

/*
	Turn `element` into the clacker, and return its controls: load() and
	repaint(). The handlers are optional, and hear the page events:
	onShownPage({ page, direction }) and onCurrentPage({ page }), with pages
	in the loaded sequence. They run before the frame is painted, so content
	they change shows in the same frame.
*/
export function createClacker(element, { onShownPage, onCurrentPage } = {}) {
	if (clacker.element) {
		throw new Error('The prototype has one clacker, until DAI-64 gives each its own state.');
	}
	clacker.element = element;
	clacker.element.append(...flapsBackToFront.map((flap) => flap.element));
	// Each handler also records its event for the ?debug panel.
	clacker.reporter = createPageReporter({
		onShownPage(event) {
			lastEvents.shown = event;
			onShownPage?.(event);
		},
		onCurrentPage(event) {
			lastEvents.current = event;
			onCurrentPage?.(event);
		}
	});
	clacker.element.addEventListener('pointerdown', pressPointer);
	clacker.element.addEventListener('pointermove', movePointer);
	clacker.element.addEventListener('pointerup', endPointer);
	clacker.element.addEventListener('pointercancel', endPointer);
	return { load, repaint: render };
}

/*
	Start the clacker over at rest on `page`, driven by `mode` (vertical,
	horizontal or spin). `name` is what the calling code calls the tab, such
	as 'Hue', and the aria-label reads it before the gesture. `pageContent(page)`
	gives a page's { label, colour } for each page in a sequence of `pageCount`
	pages, wrapping round if it's `circular`. It's asked many times a frame, so
	it must be quick, and give the same answer within a frame. Loading calls no
	handler.
*/
function load({ mode, name, pageCount, circular, pageContent, page }) {
	stopAllMotion();
	settle(0);
	bounces.length = 0;
	clacker.sequence = { pageCount, circular, pageContent };
	state.mode = mode;
	state.page = page;
	clacker.element.setAttribute('aria-label', `${name}, ${GESTURE_HINTS[mode]}`);
	resetSpin(mode === 'spin' ? page : 0);
	lastEvents.shown = null;
	lastEvents.current = null;
	clacker.reporter.reset(pageSnapshot(), clacker.sequence);
	render();
}

// Stop every frame loop and let go of the pointer, leaving the clacker where it's drawn.
function stopAllMotion() {
	stopInertia();
	stopSpinMotion();
	if (clacker.pointer && clacker.element.hasPointerCapture(clacker.pointer.id)) {
		clacker.element.releasePointerCapture(clacker.pointer.id);
	}
	clacker.pointer = null;
}

function pageSnapshot() {
	return { page: shownPage(), idle: state.phase === 'idle' };
}

// Fill the ?debug panel from state.
function renderDebug() {
	if (!debugPanel) {
		return;
	}
	const shown = shownPage();
	debugFields.mode.textContent = state.mode;
	debugFields.phase.textContent = state.phase;
	debugFields.current.textContent = sequencePage(state.page, clacker.sequence);
	debugFields.shown.textContent = sequencePage(shown, clacker.sequence);
	debugFields.shownEvent.textContent = lastEvents.shown
		? `${lastEvents.shown.page} ${lastEvents.shown.direction}`
		: '–';
	debugFields.currentEvent.textContent = lastEvents.current?.page ?? '–';
	debugFields.travel.textContent = `${state.travel.toFixed(1)}° / ${state.target}°`;
	debugFields.angle.textContent = `${hingeAngle(state.travel).toFixed(1)}°`;
	debugFields.velocity.textContent = `${state.velocity.toFixed(4)} °/ms`;
	const nowLooseness = loosenessAt(Math.abs(state.velocity));
	debugFields.looseness.textContent = `${tickLooseness().toFixed(2)} (now ${nowLooseness.toFixed(2)})`;
	debugFields.releaseSpeed.textContent = `${state.releaseSpeed.toFixed(2)} px/ms`;
	debugFields.ticks.textContent = `${completedTicks(state.travel)} / ${state.target / TICK_DEGREES}`;
	debugFields.spin.textContent = `${state.spinAngle.toFixed(1)}°`;
	debugFields.spinVelocity.textContent = `${state.spinVelocity.toFixed(4)} °/ms`;
	debugFields.slowMo.textContent = slowMo ? `${SLOW_MO_FACTOR}×` : 'off';
	slowMoToggle.checked = slowMo;
}

// Tell the calling code about any page events first, so content its handlers change shows in this frame.
function render() {
	if (!clacker.sequence) {
		return;
	}
	clacker.reporter.report(pageSnapshot());
	clacker.element.dataset.mode = state.mode;
	clacker.element.dataset.axis = state.mode === 'vertical' ? 'vertical' : 'horizontal';
	clacker.element.style.setProperty('--spin-angle', state.spinAngle);
	renderFlaps();
	renderDebug();
}

/*
	Slow-mo toggle: the checkbox in the debug panel, or the S key. Both are wired
	up only with ?debug, so S does nothing on the normal page.
*/
const slowMoToggle = debugPanel?.querySelector('[data-debug-control="slow-mo"]');

function setSlowMo(on) {
	slowMo = on;
	render();
}

if (debugPanel) {
	debugPanel.hidden = false;
	slowMoToggle.addEventListener('change', () => setSlowMo(slowMoToggle.checked));
	document.addEventListener('keydown', (event) => {
		if (event.key.toLowerCase() !== 's' || event.repeat) {
			return;
		}
		if (event.ctrlKey || event.metaKey || event.altKey) {
			return;
		}
		setSlowMo(!slowMo);
	});
}
