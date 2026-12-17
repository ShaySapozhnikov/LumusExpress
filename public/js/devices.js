// Devices page: local-time dates, a pairing code countdown, and a confirm step before revoking.
(() => {
	// Dates arrive as ISO strings, show them in the visitor's own time zone
	document.querySelectorAll('[data-local-time]').forEach((el) => {
		const date = new Date(el.getAttribute('datetime'));
		if (!Number.isNaN(date.getTime())) {
			el.textContent = date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
		}
	});

	const expiry = document.querySelector('[data-pairing-expiry]');
	const countdown = document.querySelector('[data-pairing-countdown]');
	if (expiry && countdown) {
		const expiresAt = new Date(expiry.getAttribute('datetime'));
		if (!Number.isNaN(expiresAt.getTime())) {
			expiry.textContent = expiresAt.toLocaleTimeString([], { timeStyle: 'short' });

			const tick = () => {
				const seconds = Math.round((expiresAt.getTime() - Date.now()) / 1000);
				if (seconds <= 0) {
					countdown.textContent = '(expired, generate a new one)';
					return false;
				}
				const minutes = Math.floor(seconds / 60);
				const rest = String(seconds % 60).padStart(2, '0');
				countdown.textContent = `(${minutes}:${rest} left)`;
				return true;
			};

			if (tick()) {
				const timer = setInterval(() => {
					if (!tick()) clearInterval(timer);
				}, 1000);
			}
		}
	}

	// Revoking is hard to undo, so ask first. Without JS the form just submits.
	document.querySelectorAll('form[data-confirm]').forEach((form) => {
		form.addEventListener('submit', (event) => {
			if (!window.confirm(form.dataset.confirm)) event.preventDefault();
		});
	});
})();
