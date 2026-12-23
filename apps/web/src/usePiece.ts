// Whether one of the preview's optional pieces is on (api.ts `pieces`): false until the server has
// said, so a piece that is off never flashes into view.
import { useEffect, useState } from "react";
import { type Piece, pieceKnown, pieceOn } from "./api.ts";

export function usePiece(piece: Piece): boolean {
  // As the server said already, when it has: a part that is on is drawn from its first frame.
  const [on, setOn] = useState(() => pieceKnown(piece) === true);
  useEffect(() => {
    let live = true;
    void pieceOn(piece).then((v) => live && setOn(v));
    return () => {
      live = false;
    };
  }, [piece]);
  return on;
}
