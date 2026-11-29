/** A PNG of the main screen. */
export async function takeScreenshot({ desktopCapturer, screen }) {
  const display = screen.getPrimaryDisplay();
  const thumbnailSize = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
  const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error('the screen picture is empty');
  const { width, height } = source.thumbnail.getSize();
  return { mimeType: 'image/png', base64: source.thumbnail.toPNG().toString('base64'), width, height };
}
