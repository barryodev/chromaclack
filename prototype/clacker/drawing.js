// The clacker's flaps (see Flaps in GLOSSARY.md): building them, then placing and painting them each frame.

import { clamp, lerp } from '../maths.js';
import { movingFlapIndex, restingFlapPage, tierFlapIndex } from '../pages.js';
import { bounceOffset, tierSlides } from '../rolodex.js';
import { TICK_DEGREES, drawnAngle, hingeAngle } from '../swipePhysics.js';

// Rest tilt in degrees, one per tier from front (tier 0) to back. Tiers further back lean less.
const REST_TILTS = [42, 36, 30];
// The spin tab lies flat, so a spin looks like turning a record.
const FLAT_TILTS = REST_TILTS.map(() => 0);

// Build one flap with a front and back side. `dataset` tags it so it's easy to find in DevTools.
function createFlap(name, lift, dataset = {}) {
	const element = document.createElement('div');
	element.className = `flap flap--${name}`;
	element.setAttribute('aria-hidden', 'true');
	element.style.setProperty('--lift', `${lift}px`);
	Object.assign(element.dataset, dataset);
	const front = document.createElement('div');
	front.className = 'flap-side flap-side--front';
	const back = document.createElement('div');
	back.className = 'flap-side flap-side--back';
	element.append(front, back);
	return { element, front, back };
}

/*
	Builds the clacker's flaps, and draws them each frame.

	Building makes one resting flap per tier in each half, one offstage flap behind each half's back tier,
	and the moving flap, each with a front and a back side. createClacker puts them in the clacker's
	element, back to front.

	Each frame, renderFlaps works out the page the fan is painted from and how far through its tick the
	moving flap is. It places the moving flap at its drawn angle and each tier at its rest tilt, sliding the
	tiers as the tick goes on, eased by the tick's looseness, and adds any bounce. It paints each flap side
	with its page's label and colour, and hides the flaps past a limit, which have no page.

	Reads clacker.state and clacker.bounces, and changes only the flaps' elements. Returns renderFlaps for
	render(), and flapsBackToFront for createClacker to put in the page.
*/
export function createDrawing(clacker, { facePage, drawnHingeAngle, tickLooseness, pageAt }) {
	const { state, bounces } = clacker;

	/*
		Each half gets one resting flap per tier in REST_TILTS and one offstage flap
		behind its back tier, plus the moving flap shared by both halves. Lift pushes
		each tier a hair further from the viewer than the one in front of it and
		keeps the moving flap on top of tier 0, so flaps meeting along the hinge
		don't fight over which one paints.

		One offstage flap per half is enough. A tick only moves each half by one
		tier, so at most one flap arrives or leaves at the back of each half. In a
		multi-tick inertia, renderFlaps repaints every flap's pages from the shown
		page at each tick boundary, so the same offstage flap is reused.
	*/
	const flaps = {
		start: REST_TILTS.map((_, tier) => createFlap('start', -tier, { tier })),
		end: REST_TILTS.map((_, tier) => createFlap('end', -tier, { tier })),
		offstage: {
			start: createFlap('start', -REST_TILTS.length, { offstage: '' }),
			end: createFlap('end', -REST_TILTS.length, { offstage: '' })
		},
		moving: createFlap('moving', 1)
	};

	// Back to front, so DOM order matches draw order.
	const tiersBackToFront = REST_TILTS.map((_, tier) => tier).reverse();
	const flapsBackToFront = [
		flaps.offstage.start,
		flaps.offstage.end,
		...tiersBackToFront.flatMap((tier) => [flaps.start[tier], flaps.end[tier]]),
		flaps.moving
	];

	/*
		Rest tilt for a tier, where tier 0 is the front and REST_TILTS.length - 1 the
		back. Two indices outside that range come up while a tier slides towards
		its neighbour during a tick, and both are clamped:

		- REST_TILTS.length, one past the back, is the offstage position. The back
		  tier slides towards it as it goes offstage, or comes from it as it's
		  uncovered. It holds the back tier's tilt, so flaps arriving or leaving at
		  the back don't move, and offstage flaps wait there.
		- -1, one in front of tier 0, only comes up for the tier 0 flap hidden under
		  the moving flap, so its value never shows.
	*/
	function tierTilt(tier) {
		return restTiltsForTab()[clamp(tier, 0, REST_TILTS.length - 1)];
	}

	function restTiltsForTab() {
		if (state.mode === 'spin') {
			return FLAT_TILTS;
		} else {
			return REST_TILTS;
		}
	}

	// Paint a page's label and colour on a flap side. A side with no page, past a limit, is left blank.
	function paintSide(side, page) {
		if (page === null) {
			side.textContent = '';
			side.style.removeProperty('--page-colour');
		} else {
			side.textContent = page.label;
			side.style.setProperty('--page-colour', page.colour);
		}
	}

	/*
		Place a flap at its drawn angle and paint a page on each side. Only the
		moving flap has different pages on its front and back. Every resting flap
		shows one page on both sides.
	*/
	function setFlap(flap, drawn, front, back) {
		flap.element.style.setProperty('--drawn-angle', drawn);
		paintSide(flap.front, front);
		paintSide(flap.back, back);
	}

	/*
		At rest, start tier k shows page N+k and end tier k shows page N-k. The moving
		flap stands in for tier 0 of the half it starts in, so that tier's own flap is
		hidden. In a forward tick the moving flap falls from the start half to the end
		half. Its back carries N+1's end half, and start tier 1 beneath it shows N+1's
		start half. In a backward tick it rises from the end half back up. Its front
		carries N-1's start half, and end tier 1 beneath it shows N-1's end half.

		As the tick progresses, each tier slides one place towards its pose for the
		next page, linearly when tight and eased when loose. In a forward tick start
		tiers move forward and end tiers move back, and a backward tick is the
		mirror image. When the tick completes every flap already sits in the next
		page's rest pose, so nothing jumps. Offstage flaps wait behind the back tier
		at its tilt, already showing their pages. A back tier rising away uncovers
		one, and a back tier being covered by the tier in front goes offstage.
	*/
	function renderFlaps() {
		const page = facePage();
		const forward = hingeAngle(state.travel) >= 0;
		// The fan follows the moving flap as it's drawn, so the stacks react as it falls,
		// not as travel catches up.
		const angle = drawnHingeAngle();
		const slides = tierSlides(Math.abs(angle) / TICK_DEGREES, tickLooseness(), forward);
		const movingDrawn = placeMovingFlap(page, forward, angle);
		placeHalf('start', page, forward, slides.start, movingDrawn);
		placeHalf('end', page, forward, slides.end, movingDrawn);
	}

	/*
		Place the moving flap for a tick and paint its pages. It keeps tier 0's tilt for the whole tick.

		`page` is the page the fan is painted from, `forward` is the tick's direction, and `angle` is the
		moving flap's drawn hinge angle, from −180 to 180 (see drawnHingeAngle).

		Returns the angle the moving flap is drawn at, in degrees, after any bounce.
	*/
	function placeMovingFlap(page, forward, angle) {
		const flapIndex = movingFlapIndex(page, forward);
		const plainAngle = drawnAngle(forward ? angle : TICK_DEGREES + angle, tierTilt(0));
		const half = plainAngle < TICK_DEGREES / 2 ? 'start' : 'end';
		const drawn = plainAngle + bounceOffset(bounces, half, flapIndex);
		// Nothing ticks on the spin tab, so the moving flap lies level with end tier 0. Lifted, perspective
		// draws it a fraction bigger than the flap beside it.
		flaps.moving.element.style.setProperty('--lift', `${state.mode === 'spin' ? 0 : 1}px`);
		setFlap(flaps.moving, drawn, pageAt(flapIndex), pageAt(flapIndex + 1));
		return drawn;
	}

	/*
		Place one half's tiers and its offstage flap, from the hinge out, and paint their pages.

		`half` is 'start' or 'end'. The start half is the top on the vertical tab and the right on the
		horizontal tab, and a forward tick carries the moving flap from the start half to the end half.
		`page` is the page the fan is painted from, and `forward` is the tick's direction. `slide` is how far
		through the tick this half's tiers have moved, from 0 to 1 (see tierSlides). `movingDrawn` is the
		angle the moving flap is drawn at.

		The moving flap starts the tick as the front flap of the half it leaves, so that half's tier 0 is
		hidden while the moving flap is drawn in its place. As the tick goes on, the half it leaves closes up,
		with each tier moving one place towards the hinge. The half it lands in makes room, with each tier
		moving one place away. Near a limit, the flaps past it have no page, so they're hidden and the fan
		thins.
	*/
	function placeHalf(half, page, forward, slide, movingDrawn) {
		// A forward tick leaves the start half, and a backward one leaves the end half.
		const leavingHalf = forward ? 'start' : 'end';
		const leaving = half === leavingHalf;
		let frontmost = movingDrawn;
		flaps[half].forEach((flap, tier) => {
			const movingFlapStandsIn = (leaving && tier === 0);
			const towards = leaving ? tier - 1 : tier + 1;
			const tilt = lerp(tierTilt(tier), tierTilt(towards), slide);
			const flapIndex = tierFlapIndex(half, tier, page);
			frontmost = placeRestingFlap(flap, half, tilt, flapIndex, frontmost, movingFlapStandsIn);
		});
		const offstageTier = REST_TILTS.length;
		const offstageIndex = tierFlapIndex(half, offstageTier, page);
		placeRestingFlap(flaps.offstage[half], half, tierTilt(offstageTier), offstageIndex, frontmost, false);
	}

	/*
		Place a resting flap and paint its page on both sides, or hide it.

		`flap` is the flap to place, resting in `half` ('start' or 'end') at rest tilt `tilt`, in degrees.
		`flapIndex` is its flap index (see Flaps in pages.js). `frontmost` is the angle the flap in front of it
		is drawn at. `movingFlapStandsIn` is true when the moving flap is drawn in this flap's place.

		The flap is hidden when the moving flap stands in for it, or when it has no page because it's past a
		limit. No flap is drawn past the one in front of it, so a bouncing flap gets pushed along instead of
		passed through. Returns the angle the next flap out mustn't pass: this flap's, or `frontmost` again if
		this flap is hidden.
	*/
	function placeRestingFlap(flap, half, tilt, flapIndex, frontmost, movingFlapStandsIn) {
		const page = pageAt(restingFlapPage(half, flapIndex));
		flap.element.hidden = (movingFlapStandsIn || page === null);
		if (flap.element.hidden) {
			return frontmost;
		} else {
			const restAngle = half === 'start' ? 0 : TICK_DEGREES;
			const bounced = drawnAngle(restAngle, tilt) + bounceOffset(bounces, half, flapIndex);
			const drawn = half === 'start' ? Math.min(bounced, frontmost) : Math.max(bounced, frontmost);
			setFlap(flap, drawn, page, page);
			return drawn;
		}
	}

	return { renderFlaps, flapsBackToFront };
}
