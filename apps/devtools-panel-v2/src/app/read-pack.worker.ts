/// <reference lib="webworker" />
import { readPackText } from './read-pack';

// Reads a pack file off the panel's thread: parsing a big spec's YAML and making it into a pack takes a second.
addEventListener(
  'message',
  ({ data }: MessageEvent<{ text: string; url?: string }>) => {
    readPackText(data.text, data.url).then(
      (result) => postMessage(result),
      (error: unknown) =>
        postMessage({
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  },
);
