/** Somebody in Indonesia, or who reads Indonesian: also with a computer that speaks English, as most
 *  there do. Windows only knows the zone together with the country it was set up for. */
export function inIndonesia(
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  languages: readonly string[] = navigator.languages ?? [navigator.language],
): boolean {
  return /^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/.test(zone) || languages.some((l) => /^(id|in)\b/i.test(l));
}
