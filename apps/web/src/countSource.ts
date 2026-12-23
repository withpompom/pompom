/** A count site, discoverable without copying note paths or command details into the DOM. */
export function countMark(id: string) {
  return { "data-kind": "count", "data-count-id": id };
}
