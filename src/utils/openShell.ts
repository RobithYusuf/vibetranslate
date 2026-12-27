/** Opens an address in the browser of the user. */
export const openShell = async (url: string) => {
  const { open } = await import('@tauri-apps/plugin-shell');
  await open(url);
};
