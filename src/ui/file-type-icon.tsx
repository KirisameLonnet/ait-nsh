import { Image } from "nsh";

import { fileIconSvg } from "./file-type-icons";

const sources = new Map<string, string>();

function fileTypeSource(name: string): string {
  const svg = fileIconSvg(name);
  let uri = sources.get(svg);
  if (!uri) {
    uri = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    sources.set(svg, uri);
  }
  return uri;
}

/** What type of file a row or tab is, by its name. */
export function FileTypeIcon(props: { readonly name: string; readonly size: number; readonly testID?: string }) {
  return (
    <Image
      testID={props.testID}
      src={fileTypeSource(props.name)}
      accessible={false}
      style={{ width: props.size, height: props.size, flexShrink: 0, objectFit: "contain" }}
    />
  );
}
