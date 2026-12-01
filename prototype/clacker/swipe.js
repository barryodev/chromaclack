// The clacker's swipe (see Swiping in GLOSSARY.md): the drag, then inertia to a landing, with each flap's
// fall and clack on the way.

import { clamp, lerp } from '../maths.js';
import { movingFlapIndex, sequencePage, ticksToLimits } from '../pages.js';
import {
	CLACK_KICK,
	MAX_CLACK_STRENGTH,
	MAX_FALL_POINT,
	MAX_FALL_PULL,
	MIN_CLACK_STRENGTH,
	MIN_FALL_POINT,
	MIN_FALL_PULL,
	flapRandom,
	loosenessAt,
	movingTravel
} from '../rolodex.js';
import { addToReleaseWindow, windowVelocity } from '../sampling.js';
import {
	COAST_DEGREES_PER_PIXEL,
	DRAG_DEGREES_PER_PIXEL,
	MOUSE_DRAG_DEGREES_PER_PIXEL,
	MOUSE_FRICTION,
	TICK_DEGREES,
	coastMotion,
	fallLooseness,
	hingeAngle,
	landingsWithin,
	planInertia,
	swipeRange,
	tickBounds,
	toppleMotion
} from '../swipePhysics.js';

/*
	The swipe on the vertical and horizontal tabs, from press to landing.

	A press starts a drag, or catches a flap that's still moving and keeps the ticks it has completed.
	While the finger moves, travel follows it, held inside the limits. Letting go plans inertia to a
	landing: a coast if friction can carry the flap there, or a topple if not. The inertia loop then
	moves the flap each frame until it lands, and settle commits the pages it ticked through.

	On the way, each tick holds its looseness from the speed it started at. Past its fall point, a loose
	flap falls ahead of travel onto the stack, and clacks when it lands there, which starts a bounce.

	Reads and changes clacker.state and clacker.pointer, and keeps the inertia loop private. Returns the
	drag handlers for the pointer wiring, stopInertia and settle for loading, and tickLooseness for drawing.
*/
export function createSwipe(
	clacker,
	{ render, startFrameLoop, clack, grabBounces, travelPage, drawnHingeAngle }
) {
	const { state } = clacker;
	let inertiaLoop = null;

	// Pointer position along the swipe axis, oriented so forward is positive.
	function axisPosition(event) {
		if (state.mode === 'vertical') {
			return event.clientY;
		} else {
			return -event.clientX;
		}
	}

	function startSwipe(event) {
		if (state.phase === 'inertia') catchFlap();
		const position = axisPosition(event);
		const degreesPerPixel =
			event.pointerType === 'mouse' ? MOUSE_DRAG_DEGREES_PER_PIXEL : DRAG_DEGREES_PER_PIXEL;
		// Offset the start so the drag carries on from the caught flap's travel. It's 0 when idle.
		const start = position - state.travel / degreesPerPixel;
		const samples = [{ position, time: event.timeStamp }];
		clacker.pointer = { id: event.pointerId, start, degreesPerPixel, samples };
		// Either flap at the hinge could end up under the finger, depending on which way the drag goes.
		grabBounces([travelPage(), travelPage() - 1]);
		state.phase = 'dragging';
		state.velocity = 0;
		holdTickLooseness();
	}

	// Keep the completed ticks, and pick the flap up where it's drawn.
	function catchFlap() {
		const angle = drawnHingeAngle();
		stopInertia();
		state.page = travelPage();
		state.travel = angle;
		state.target = 0;
		state.inertia = null;
	}

	/*
		Move the swipe with the finger.

		`event` is a pointermove from the finger that started the swipe. Sets state.travel from how far the
		finger has moved, clamped to the swipe's range, and state.velocity from its recent speed. While the
		drag is held at a limit, clacker.pointer.start moves along with the finger.
	*/
	function dragSwipe(event) {
		// Phones batch several moves into one event. The coalesced ones give the release window more samples.
		const moves = event.getCoalescedEvents?.() ?? [];
		for (const move of moves.length > 0 ? moves : [event]) addSample(move);
		const position = axisPosition(event);
		// A drag can tick through pages by itself, as far as inertia could land.
		const range = currentSwipeRange();
		const draggedTravel = (position - clacker.pointer.start) * clacker.pointer.degreesPerPixel;
		state.travel = clamp(draggedTravel, range.lowest, range.highest);
		// Held at a limit, the start moves with the finger, so turning back moves the flap straight away.
		if (state.travel !== draggedTravel) {
			clacker.pointer.start = position - state.travel / clacker.pointer.degreesPerPixel;
		}
		state.velocity = windowVelocity(clacker.pointer.samples) * clacker.pointer.degreesPerPixel;
		holdTickLooseness();
	}

	// The travel this swipe can reach from the current page, up to the limits (see swipeRange).
	function currentSwipeRange() {
		return swipeRange(ticksToLimits(state.page, clacker.sequence));
	}

	function addSample(event) {
		const sample = { position: axisPosition(event), time: event.timeStamp };
		clacker.pointer.samples = addToReleaseWindow(clacker.pointer.samples, sample);
	}

	/*
		Let go of the swipe, and set the flap coasting or toppling to a landing.

		`event` is the pointerup or pointercancel that ends the swipe. Works out the release speed from the
		finger's recent samples, plans inertia to a landing inside the limits, and starts it. Clears
		clacker.pointer.
	*/
	function releaseSwipe(event) {
		// The lift's own sample shows if the finger stopped before lifting. A cancel's position isn't reliable.
		if (event.type === 'pointerup') addSample(event);
		const releaseVelocity = windowVelocity(clacker.pointer.samples);
		state.velocity = releaseVelocity * COAST_DEGREES_PER_PIXEL;
		state.releaseSpeed = Math.abs(releaseVelocity);
		clacker.pointer = null;
		const normalFriction = event.pointerType === 'mouse' ? MOUSE_FRICTION : 1;
		// A landing past a limit isn't offered, so a flick that would coast past one lands on it instead.
		const landings = landingsWithin(currentSwipeRange());
		const plan = planInertia(state.travel, state.velocity, landings, normalFriction);
		state.phase = 'inertia';
		state.target = plan.target;
		state.inertia = {
			start: state.travel,
			velocity: state.velocity,
			releaseLooseness: loosenessAt(Math.abs(state.velocity)),
			fall: null, // See updateFall.
			coasts: plan.coasts,
			frictionScale: plan.frictionScale,
			durationMs: plan.durationMs,
			elapsedMs: 0
		};
		startInertia();
	}

	function startInertia() {
		inertiaLoop = startFrameLoop((frameMs) => {
			tickInertia(frameMs);
			render();
			return state.phase === 'inertia';
		});
	}

	function stopInertia() {
		inertiaLoop?.stop();
	}

	// Move the flap to where inertia has carried it after `frameMs` more ms, and settle once it lands.
	function tickInertia(frameMs) {
		const inertia = state.inertia;
		inertia.elapsedMs += frameMs;
		const motion = inertia.coasts
			? coastMotion(inertia, state.target, inertia.elapsedMs)
			: toppleMotion(inertia, state.target, inertia.elapsedMs);
		state.travel = motion.travel;
		state.velocity = motion.velocity;
		holdTickLooseness();
		checkClack(inertia, motion.landed);
		// Both motions stop on the target, so settling there doesn't move the flap.
		if (motion.landed) settle(state.target / TICK_DEGREES);
		else updateFall(inertia);
	}

	/*
		Hold the looseness of the tick in progress. It's sampled from the flap's speed as the tick starts
		and held until it ends, so a tick's shape never changes partway through. A tick is known by the
		page travel has reached and its direction. The swipe calls this each time it moves travel or sets
		the speed. Changes state.heldLooseness when a new tick has started, and nothing otherwise.
	*/
	function holdTickLooseness() {
		const page = travelPage();
		const forward = hingeAngle(state.travel) >= 0;
		const held = state.heldLooseness;
		if (held?.page !== page || held.forward !== forward) {
			state.heldLooseness = { page, forward, looseness: loosenessAt(Math.abs(state.velocity)) };
		}
	}

	// Read the looseness of the tick in progress, without changing anything. At rest, with no tick held,
	// it's the looseness at the flap's speed now.
	function tickLooseness() {
		if (state.heldLooseness) {
			return state.heldLooseness.looseness;
		} else {
			return loosenessAt(Math.abs(state.velocity));
		}
	}

	// A flap's own fall point, pull and clack strength (see Fall and Clack in GLOSSARY.md). They come from its
	// page in the sequence, so the flap moves the same way each time it comes round a circular sequence.
	function ownFlapRandom(flapIndex, salt) {
		return flapRandom(sequencePage(flapIndex, clacker.sequence), salt);
	}

	/*
		The clacker carries a moving flap up to the top of its tick. Once inertia
		carries it past its fall point, gravity takes over and it falls ahead
		of travel onto the stack, where it waits for travel to finish the tick.
		The pull scales with looseness, so a fast swipe keeps an even motion.
		Progress is measured from the end of the tick inertia is moving away
		from, so a snap back falls back over the top towards the start half.

		`fall` is { low, to, direction, fallStartMs, pull, flapIndex, looseness,
		clacked } for the tick in progress, or null until the flap passes its fall
		point. It's dropped at each new tick.
	*/
	function updateFall(inertia) {
		const [low, high] = tickBounds(state.travel);
		if (inertia.fall?.low === low) {
			return;
		}
		inertia.fall = null;
		const direction = state.target > state.travel ? 1 : -1;
		const covered = (state.travel - (direction > 0 ? low : high)) * direction;
		const flapIndex = movingFlapIndex(travelPage(), hingeAngle(state.travel) >= 0);
		const fallPoint = lerp(MIN_FALL_POINT, MAX_FALL_POINT, ownFlapRandom(flapIndex, 0));
		if (covered < fallPoint * TICK_DEGREES) {
			return;
		}
		const looseness = fallLooseness({
			releaseStart: inertia.start,
			low,
			high,
			releaseLooseness: inertia.releaseLooseness,
			heldLooseness: tickLooseness()
		});
		const pull = lerp(MIN_FALL_PULL, MAX_FALL_PULL, ownFlapRandom(flapIndex, 1)) * looseness;
		const to = direction > 0 ? high : low;
		const fallStartMs = inertia.elapsedMs;
		inertia.fall = { low, to, direction, fallStartMs, pull, flapIndex, looseness, clacked: false };
	}

	// Clack once the falling flap reaches the stack, or once travel gets there first or inertia lands.
	function checkClack(inertia, landed) {
		const fall = inertia.fall;
		if (!fall || fall.clacked) {
			return;
		}
		const fallMs = inertia.elapsedMs - fall.fallStartMs;
		const travelThere = (state.travel - fall.to) * fall.direction >= 0;
		if (!landed && !travelThere && movingTravel(state.inertia, state.travel) !== fall.to) {
			return;
		}
		fall.clacked = true;
		const impactSpeed = Math.abs(state.velocity) + fall.pull * fallMs;
		const strength = lerp(MIN_CLACK_STRENGTH, MAX_CLACK_STRENGTH, ownFlapRandom(fall.flapIndex, 2));
		const kick = impactSpeed * fall.looseness * strength * CLACK_KICK;
		if (kick <= 0) {
			return;
		}
		const half = fall.direction > 0 ? 'end' : 'start';
		clack(half, fall.flapIndex, kick);
	}

	// Commit `pageDelta` and return the clacker to rest. The flap resets to the start half instantly.
	function settle(pageDelta) {
		state.page += pageDelta;
		state.phase = 'idle';
		state.travel = 0;
		state.velocity = 0;
		state.target = 0;
		state.inertia = null;
		state.heldLooseness = null;
	}

	return { startSwipe, dragSwipe, releaseSwipe, stopInertia, settle, tickLooseness };
}
