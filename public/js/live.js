// Dashboard live updates: keeps the pet and Today cards current without reloading.
// The server pushes freshly rendered card HTML over a WebSocket (/live, see LiveService) whenever the
// pet changes: the Mac app reported activity, the pet died, or an egg hatched anywhere.
(() => {
	if (!document.querySelector('[data-live="petCard"]') || !('WebSocket' in window)) return;

	const status = document.querySelector('[data-live-status]');
	const SIGNED_OUT = 4001;
	let retryDelay = 1000;
	let socket = null;

	const showStatus = (live) => {
		if (!status) return;
		status.hidden = false;
		status.classList.toggle('liveStatus--on', live);
		status.textContent = live ? 'Live' : 'Reconnecting…';
	};

	// Replace one card with the pushed copy. A half-typed pet name is kept by skipping the swap.
	const swap = (name, html) => {
		const current = document.querySelector(`[data-live="${name}"]`);
		if (!current || typeof html !== 'string') return;
		const typing = current.querySelector('input[type="text"]');
		if (typing && typing.value && document.activeElement === typing) return;
		const template = document.createElement('template');
		template.innerHTML = html.trim();
		const next = template.content.querySelector(`[data-live="${name}"]`);
		if (next) current.replaceWith(next);
	};

	const connect = () => {
		const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
		socket = new WebSocket(`${scheme}${location.host}/live`);

		socket.addEventListener('open', () => {
			retryDelay = 1000;
			showStatus(true);
		});
		socket.addEventListener('message', (event) => {
			let message;
			try { message = JSON.parse(event.data); } catch { return; }
			if (message.type !== 'cards') return;
			swap('petCard', message.petCard);
			swap('todayCard', message.todayCard);
		});
		socket.addEventListener('close', (event) => {
			socket = null;
			// signed out elsewhere: reload so the server sends us to the sign-in page
			if (event.code === SIGNED_OUT) { location.reload(); return; }
			showStatus(false);
			setTimeout(connect, retryDelay);
			retryDelay = Math.min(retryDelay * 2, 30000);
		});
	};

	// a laptop waking up: reconnect now instead of waiting out the backoff
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible' && !socket) {
			retryDelay = 1000;
			connect();
		}
	});

	connect();
})();
