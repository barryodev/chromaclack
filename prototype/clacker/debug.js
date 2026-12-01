// The ?debug panel: the clacker's state written out each frame, and the slow-mo toggle.

import { sequencePage } from '../pages.js';
import { loosenessAt } from '../rolodex.js';
import { TICK_DEGREES, completedTicks, hingeAngle } from '../swipePhysics.js';

const SLOW_MO_FACTOR = 0.2; // ?debug slow-mo slows inertia and the seat by this much.

/*
	The ?debug panel, shown only when the page's address has ?debug (and not ?debug=false).

	renderDebug writes the clacker's state into the panel each frame: the mode and phase, the current and
	shown pages and the last page events, travel, speed, looseness, the spin angle, and slow-mo. Slow-mo
	is toggled by the panel's checkbox or the S key. It slows everything the clacker drives itself,
	through timeScale, which startFrameLoop scales each frame by.

	Reads clacker.state, clacker.sequence and clacker.lastEvents, and changes only the panel and its own
	slow-mo setting. Without ?debug, renderDebug does nothing and timeScale is always 1. Returns
	renderDebug for render(), and timeScale for startFrameLoop.
*/
export function createDebug(clacker, { render, shownPage, tickLooseness }) {
	const { state, lastEvents } = clacker;
	let slowMo = false; // Only the ?debug panel can turn this on.

	const debugParam = new URLSearchParams(location.search).get('debug');
	const debugPanel = debugParam !== null && debugParam !== 'false' ? document.querySelector('.debug') : null;
	const debugElements = debugPanel ? [...debugPanel.querySelectorAll('[data-debug]')] : [];
	const debugFields = Object.fromEntries(debugElements.map((field) => [field.dataset.debug, field]));

	// How fast motion the clacker drives itself runs: 1 normally, SLOW_MO_FACTOR in slow-mo.
	function timeScale() {
		if (slowMo) {
			return SLOW_MO_FACTOR;
		} else {
			return 1;
		}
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

	return { renderDebug, timeScale };
}
