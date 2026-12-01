// The clacker's spin (see Spinning in GLOSSARY.md): the drag, the spin-down and the seat.

import { clamp } from '../maths.js';
import { spinRange, spinShownPage } from '../pages.js';
import { addToReleaseWindow } from '../sampling.js';
import {
	SEAT_SPEED,
	SPIN_DETENT_DEGREES,
	dragHeading,
	heldReleaseVelocity,
	rimSpeed,
	seatAim,
	shortestTurn,
	spinDownDistance,
	spinDownSpeed,
	spinDownTime,
	spinDownTimeTo,
	stepSpinSeat
} from '../spinPhysics.js';

/*
	The spin on the spin tab, from press to seat.

	A press starts a drag, or catches a spin that's still turning and stops it dead where it's drawn.
	While the finger moves, the clacker turns 1:1 with the finger's angle round its centre, held between
	the limits of a finite sequence. Letting go turns the finger's speed along the rim into a spin: a fast
	release spins down under spin friction, and a slow one seats straight away. The seat is a spring that
	pulls the clacker into a detent, recoiling off a limit if it reaches one. When the seat comes to rest,
	the detent's page becomes current.

	Reads and changes clacker.state and clacker.pointer, measures clacker.element, and keeps the spin loop
	private. Returns the drag handlers for the pointer wiring, stopSpinMotion and resetSpin for loading,
	and spinHeading and seatDetent, which the shown page and the face are worked out from.
*/
export function createSpin(clacker, { render, startFrameLoop }) {
	const { state } = clacker;
	let spinLoop = null;

	function pointerAngle(event) {
		const { centre } = clacker.pointer;
		return (Math.atan2(event.clientY - centre.y, event.clientX - centre.x) * 180) / Math.PI;
	}

	// Start a spin drag where the pointer pressed. A press during a spin-down or seat is a catch, so the
	// clacker stops where it's drawn.
	function startSpin(event) {
		stopSpinMotion();
		state.spinVelocity = 0;
		state.spinDown = null;
		const rect = clacker.element.getBoundingClientRect();
		clacker.pointer = {
			id: event.pointerId,
			centre: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
			// The layout width, since a turned clacker's bounding box is wider than the clacker.
			rimRadius: clacker.element.offsetWidth / 2,
			samples: [],
			// A press has no heading until the finger turns the clacker.
			dragHeading: { heading: 0, anchor: state.spinAngle }
		};
		clacker.pointer.lastAngle = pointerAngle(event);
		addSpinSample(event);
		state.phase = 'dragging';
	}

	/*
		Turn the clacker with the finger.

		`event` is a pointermove from the finger that started the spin. Turns state.spinAngle 1:1 with the
		finger's angle round the centre, but no further than a limit. Samples the finger for the release speed,
		and moves clacker.pointer.lastAngle to the finger's angle. That carries on while the clacker is held at
		a limit, so turning back moves it straight away. Updates clacker.pointer.dragHeading from the turned
		angle, so a drag held at a limit keeps its heading.
	*/
	function dragSpin(event) {
		// Phones batch several moves into one event. The coalesced ones give the release window more samples.
		const moves = event.getCoalescedEvents?.() ?? [];
		for (const move of moves.length > 0 ? moves : [event]) addSpinSample(move);
		const angle = pointerAngle(event);
		const range = spinRange(clacker.sequence);
		const turnedAngle = state.spinAngle + shortestTurn(clacker.pointer.lastAngle, angle);
		state.spinAngle = clamp(turnedAngle, range.lowest, range.highest);
		clacker.pointer.lastAngle = angle;
		clacker.pointer.dragHeading = dragHeading(clacker.pointer.dragHeading, state.spinAngle);
	}

	function addSpinSample(event) {
		const sample = { x: event.clientX, y: event.clientY, time: event.timeStamp };
		clacker.pointer.samples = addToReleaseWindow(clacker.pointer.samples, sample);
	}

	/*
		Let go of the spin, and start the clacker turning on by itself.

		`event` is the pointerup or pointercancel from the finger that started the spin. A cancel is handled
		like a lift, so the clacker never stops between detents.

		Sets state.spinVelocity, in °/ms clockwise positive, from the finger's speed along the rim, turned into
		a spin at the rim radius, so a flick near the centre doesn't spin wildly. A finger held at a limit, the
		lowest or highest detent of a finite sequence, and still heading past it lets go with no speed. Sets
		state.releaseSpeed to the rim speed for the debug panel, and lets go of the pointer. Then a fast
		release spins down and a slow one seats straight away. state.spinAngle isn't changed.
	*/
	function releaseSpin(event) {
		// The lift's own sample shows if the finger stopped before lifting. A cancel's position isn't reliable.
		if (event.type === 'pointerup') addSpinSample(event);
		const releaseRimSpeed = rimSpeed(clacker.pointer.samples, clacker.pointer.centre);
		state.releaseSpeed = Math.abs(releaseRimSpeed);
		const releaseVelocity = ((releaseRimSpeed / clacker.pointer.rimRadius) * 180) / Math.PI;
		state.spinVelocity = heldReleaseVelocity(state.spinAngle, releaseVelocity, spinRange(clacker.sequence));
		clacker.pointer = null;
		if (Math.abs(state.spinVelocity) > SEAT_SPEED) {
			startSpinDown();
		} else {
			startSeat();
		}
		startSpinMotion();
	}

	/*
		Start the spin-down from where the finger let go.

		Reads state.spinAngle, the clacker's angle in degrees, and state.spinVelocity, its speed in °/ms, both
		clockwise positive. Sets state.phase to 'spin-down' and state.spinDown to what stepSpinDown needs:
		where it started and how fast, how long until it's slow enough to hand over to the seat, the limit it's
		turning towards, and when it will reach that limit. A limit is the lowest or highest detent of a finite
		sequence. A circular sequence has none, so the limit is Infinity going forward and −Infinity going back,
		and it's never reached.
	*/
	function startSpinDown() {
		const speed = Math.abs(state.spinVelocity);
		const range = spinRange(clacker.sequence);
		const limit = state.spinVelocity > 0 ? range.highest : range.lowest;
		state.phase = 'spin-down';
		state.spinDown = {
			start: state.spinAngle,
			velocity: state.spinVelocity,
			elapsedMs: 0,
			handoverMs: spinDownTime(speed, SEAT_SPEED),
			limit,
			hitMs: spinDownTimeTo(speed, Math.abs(limit - state.spinAngle))
		};
	}

	/*
		Move the spin-down on by one frame.

		`frameMs` is how long the frame took, in milliseconds, already slowed if slow-mo is on.

		Moves state.spinAngle and state.spinVelocity to where the spin-down has carried the clacker, working
		them out from the time since it started. It stops early at whichever comes first:
		- the limit, where it seats into the limit's detent. The seat's first step carries it onto the limit,
		  and it recoils off it there (see stepSpinSeat). What's left of the frame goes to the seat.
		- slowing down enough to hand over to the seat, which aims at the detent nearest where it would stop.
	*/
	function stepSpinDown(frameMs) {
		const spinDown = state.spinDown;
		const endMs = Math.min(spinDown.handoverMs, spinDown.hitMs);
		const leftoverMs = Math.max(0, spinDown.elapsedMs + frameMs - endMs);
		spinDown.elapsedMs = Math.min(spinDown.elapsedMs + frameMs, endMs);
		const direction = Math.sign(spinDown.velocity);
		const speed = Math.abs(spinDown.velocity);
		state.spinAngle = spinDown.start + direction * spinDownDistance(speed, spinDown.elapsedMs);
		state.spinVelocity = direction * spinDownSpeed(speed, spinDown.elapsedMs);
		if (spinDown.elapsedMs === spinDown.hitMs) {
			seatInto(spinDown.limit);
			stepSeat(leftoverMs);
		} else if (spinDown.elapsedMs === spinDown.handoverMs) {
			startSeat();
		}
	}

	// Seat into the detent nearest where the spin-down would stop from here, but not past a limit,
	// carrying on at the spin's velocity.
	function startSeat() {
		const speed = Math.abs(state.spinVelocity);
		const stopDistance = spinDownDistance(speed, spinDownTime(speed, 0));
		const naturalStop = state.spinAngle + Math.sign(state.spinVelocity) * stopDistance;
		seatInto(seatAim(naturalStop, spinRange(clacker.sequence)));
	}

	// Start seating into `detent`, an angle in degrees, carrying on at the spin's velocity. Ends any spin-down.
	function seatInto(detent) {
		state.phase = 'seating';
		state.spinDown = null;
		state.spinDetent = detent;
	}

	// Turn the clacker through its spin-down and seat until it comes to rest.
	function startSpinMotion() {
		spinLoop = startFrameLoop((frameMs) => {
			if (state.phase === 'spin-down') stepSpinDown(frameMs);
			else stepSeat(frameMs);
			render();
			return state.phase === 'spin-down' || state.phase === 'seating';
		});
	}

	// The spin heading (see GLOSSARY.md): the drag's while dragging, the way a spin-down turns,
	// and 0 otherwise.
	function spinHeading() {
		if (state.phase === 'dragging') {
			return clacker.pointer.dragHeading.heading;
		} else if (state.phase === 'spin-down') {
			return Math.sign(state.spinVelocity);
		} else {
			return 0;
		}
	}

	// The detent the spin is seating into, or null when it isn't seating.
	function seatDetent() {
		if (state.phase === 'seating') {
			return state.spinDetent;
		} else {
			return null;
		}
	}

	// Stop the spin's frame loop, leaving the clacker where it's drawn. A catch uses this to stop it dead.
	function stopSpinMotion() {
		spinLoop?.stop();
	}

	/*
		Move the seat on by one frame. A seat is the spring that pulls the clacker into a detent, one of the
		angles a spin comes to rest on, once the spin has slowed.

		`frameMs` is how long the frame took, in milliseconds, already slowed if slow-mo is on.

		Moves state.spinAngle, the clacker's angle in degrees, and state.spinVelocity, its speed in °/ms, both
		clockwise positive, on by the spring's pull towards state.spinDetent, the detent's angle in degrees.
		If the clacker reaches a limit, the lowest or highest detent of a finite sequence, it turns back off it,
		keeping part of its speed (see stepSpinSeat). state.spinDetent and the sequence aren't changed.

		Once the seat is close enough to rest, it puts the clacker exactly on the detent and stops it, sets
		state.page to the detent's page and state.phase to 'idle'. The next render tells the calling code that
		page is now current. Returns nothing.
	*/
	function stepSeat(frameMs) {
		const seat = { angle: state.spinAngle, velocity: state.spinVelocity, detent: state.spinDetent };
		const stepped = stepSpinSeat(seat, frameMs, spinRange(clacker.sequence));
		if (stepped.atRest) {
			state.page = spinShownPage(state.spinDetent, null);
			state.spinAngle = state.spinDetent;
			state.spinVelocity = 0;
			state.phase = 'idle';
		} else {
			state.spinAngle = stepped.angle;
			state.spinVelocity = stepped.velocity;
		}
	}

	// Put the spin at rest on `page`'s detent. Each detent is a page, counting from page 0 at 0°.
	function resetSpin(page) {
		state.spinAngle = page * SPIN_DETENT_DEGREES;
		state.spinVelocity = 0;
		state.spinDown = null;
	}

	return { startSpin, dragSpin, releaseSpin, stopSpinMotion, resetSpin, spinHeading, seatDetent };
}
