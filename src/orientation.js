const orientationAction = document.getElementById('orientation-action');
const orientationMessage = document.getElementById('orientation-message');

orientationAction.addEventListener('click', async () => {
  try {
    await document.documentElement.requestFullscreen();
  } catch {
    orientationMessage.textContent =
      'Fullscreen is unavailable here. Turn on auto-rotate and rotate your device for the best experience.';
    return;
  }

  if (typeof screen.orientation?.lock !== 'function') {
    orientationMessage.textContent =
      'Fullscreen is on. Turn on auto-rotate and rotate your device for the best experience.';
    return;
  }

  try {
    await screen.orientation.lock('landscape');
  } catch {
    orientationMessage.textContent =
      'Fullscreen is on. Turn on auto-rotate and rotate your device for the best experience.';
  }
});
