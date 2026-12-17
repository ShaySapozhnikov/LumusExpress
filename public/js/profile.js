// Profile page: preview the chosen avatar and reject files over 2 MB before uploading.
// This is only a convenience, the server checks size and file type again.
(() => {
	const form = document.querySelector('[data-avatar-form]');
	if (!form) return;

	const input = form.querySelector('[data-avatar-input]');
	const preview = form.querySelector('[data-avatar-preview]');
	const current = form.querySelector('[data-avatar-current]');
	const errorBox = form.querySelector('[data-avatar-error]');
	const submit = form.querySelector('[data-avatar-submit]');
	const maxBytes = Number(form.dataset.maxBytes) || 2 * 1024 * 1024;
	const allowedTypes = ['image/png', 'image/jpeg', 'image/webp'];

	let previewUrl = null;

	function showError(message) {
		errorBox.textContent = message;
		errorBox.hidden = !message;
		input.setAttribute('aria-invalid', message ? 'true' : 'false');
	}

	function clearPreview() {
		// Free the temporary blob URL, otherwise it stays in memory until the page closes
		if (previewUrl) URL.revokeObjectURL(previewUrl);
		previewUrl = null;
		preview.removeAttribute('src');
		preview.hidden = true;
		current.hidden = false;
	}

	function validate(file) {
		if (!allowedTypes.includes(file.type)) return 'Please choose a PNG, JPEG or WebP image.';
		if (file.size > maxBytes) {
			const mb = (file.size / (1024 * 1024)).toFixed(1);
			return `That file is ${mb} MB. The limit is ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`;
		}
		return '';
	}

	input.addEventListener('change', () => {
		clearPreview();
		showError('');
		submit.disabled = false;

		const file = input.files && input.files[0];
		if (!file) return;

		const problem = validate(file);
		if (problem) {
			showError(problem);
			input.value = '';
			submit.disabled = true;
			return;
		}

		previewUrl = URL.createObjectURL(file);
		preview.src = previewUrl;
		preview.hidden = false;
		current.hidden = true;
	});

	form.addEventListener('submit', (event) => {
		const file = input.files && input.files[0];
		if (!file) {
			event.preventDefault();
			showError('Choose an image first.');
			input.focus();
			return;
		}
		const problem = validate(file);
		if (problem) {
			event.preventDefault();
			showError(problem);
		}
	});
})();
