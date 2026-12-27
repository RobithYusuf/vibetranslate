/** The numbers to show for so many pages: the first, the last, and those around the one that is open. 0 stands for a
 *  gap. Always as many of them, so that the buttons do not move under the pointer. */
export function pagesAround(page: number, last: number): number[] {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, 0, last];
  if (page >= last - 3) return [1, 0, last - 4, last - 3, last - 2, last - 1, last];
  return [1, 0, page - 1, page, page + 1, 0, last];
}
