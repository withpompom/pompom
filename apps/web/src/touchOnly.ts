/** A phone or a tablet: a touch screen and no mouse. */
export const touchOnly = () =>
  typeof matchMedia === "function" &&
  matchMedia("(pointer: coarse)").matches &&
  !matchMedia("(any-pointer: fine)").matches;
