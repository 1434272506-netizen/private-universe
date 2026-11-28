export async function waitForOfflineGarden(page) {
  await page.waitForFunction(
    () => document.documentElement.dataset.sceneReady === 'true' && window.__PU?.phase === 'exploring',
    null,
    { timeout: 90000 }
  );
}
