// Shared by OTIO import, editable returns and project freeze validation.
// Keep in sync with the desktop renderer in media/src/retime.rs.
export const maxCameraPrefix = 216_000;
export const maxPictureSpan = 3_600;

// The native renderer scans the camera from frame zero. Late cuts can
// require much more decoding than the portion that is actually retimed.
export function pictureBudget() {
  let spans = 0, prefixes = 0;
  return ({offset, input, output}: {offset: number, input: number, output: number}) => {
    spans += Math.max(input, output);
    prefixes += offset + input;
    return spans <= 14_400 && prefixes <= 432_000;
  };
}
