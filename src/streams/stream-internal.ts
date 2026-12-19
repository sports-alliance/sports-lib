// A package-internal capability shared by the two public module formats. The
// operation is used only by read-only calculations; it is not exported at the root.
export const streamRead = Symbol.for('@sports-alliance/sports-lib/internal-stream-read');

export type StreamReadKind = 'recorded' | 'unfilled' | 'display' | 'filtered';
