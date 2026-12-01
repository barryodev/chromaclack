// The clacker's bounces (see Bounce in GLOSSARY.md): the spring a clack sets off, and its frame loop.

import { springAtRest, stepDampedSpring } from '../maths.js';
import { BOUNCE_DAMPING, BOUNCE_SWING_MS, GRAB_FADE_MS } from '../rolodex.js';

/*
	Each clack starts a bounce: a spring in the half the flap landed in. Its `offset` is how far the
	clacked flap has rebounded towards the hinge, in drawn degrees. The flaps beneath it are knocked back
	the other way, each by a fraction of that offset. KNOCK_BACK lists the fractions, from the flap just
	beneath downwards, and any flap deeper than the list takes its last fraction.

	A bounce tracks its flap by index, not by element, so it carries on when the moving flap hands over
	to a tier at the end of a tick. Bounces run on their own frame loop, so they carry on after settle.

	The bounces live in clacker.bounces, because drawing reads them every frame.
	Returns clack() and grabBounces().
*/
export function createBounces(clacker, { render, startFrameLoop }) {
	const { state, bounces } = clacker;
	let bounceLoop = null;

	// Start a bounce in `half` for the flap at `clackedIndex`, kicked off at `kick` °/ms.
	function clack(half, clackedIndex, kick) {
		bounces.push({ half, clackedIndex, offset: 0, velocity: kick, rebound: 1, grabbed: false });
		startBounces();
	}

	// One loop moves every bounce, so a clack while bounces are moving just joins it.
	function startBounces() {
		if (bounceLoop?.running) {
			return;
		}
		bounceLoop = startFrameLoop((frameMs) => {
			stepBounces(frameMs);
			// Inertia renders every frame itself.
			if (state.phase !== 'inertia') render();
			return bounces.length > 0;
		});
	}

	// Move each bounce's spring on by `frameMs` and drop the ones at rest.
	function stepBounces(frameMs) {
		for (const bounce of bounces) {
			const spring = stepDampedSpring(
				bounce.offset, bounce.velocity, frameMs, BOUNCE_SWING_MS, BOUNCE_DAMPING
			);
			bounce.offset = spring.offset;
			bounce.velocity = spring.velocity;
			if (bounce.grabbed) bounce.rebound = Math.max(0, bounce.rebound - frameMs / GRAB_FADE_MS);
		}
		for (let index = bounces.length - 1; index >= 0; index--) {
			const bounce = bounces[index];
			if (springAtRest(bounce.offset, bounce.velocity)) bounces.splice(index, 1);
		}
	}

	// The finger takes over these flaps, so their rebounds fade out. The knock-backs beneath carry on.
	function grabBounces(flapIndices) {
		for (const bounce of bounces) if (flapIndices.includes(bounce.clackedIndex)) bounce.grabbed = true;
	}

	return { clack, grabBounces };
}
