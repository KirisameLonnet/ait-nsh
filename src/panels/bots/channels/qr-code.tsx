import { Canvas, View } from "nsh";

import { ErrorText } from "../common";
import { qrMatrix } from "./qr";

/** A scannable code: black modules on white, whatever the theme, with its quiet zone. */
export function QrCode(props: { value: string; label: string }) {
  const matrix = () => {
    try {
      return qrMatrix(props.value);
    } catch {
      return undefined;
    }
  };
  return (
    <View accessible accessibilityLabel={props.label} class="self-center">
      <If when={matrix()} else={<ErrorText text={props.value} />}>
        {(rows) => (
          <Canvas
            style={{ width: 240, height: 240 }}
            draw={(cx, size) => {
              const grid = rows();
              const unit = Math.min(size.width, size.height) / (grid.length + 8);
              cx.fillStyle = "white";
              cx.fillRect(0, 0, size.width, size.height);
              cx.fillStyle = "black";
              grid.forEach((row, y) =>
                row.forEach((dark, x) => {
                  if (dark) cx.fillRect((x + 4) * unit, (y + 4) * unit, unit, unit);
                }),
              );
            }}
          />
        )}
      </If>
    </View>
  );
}
