// graphology's own types do not resolve under NodeNext (they describe the module as a namespace),
// so the few calls used here are typed by hand. At run time these are the libraries as they are.
import GraphLib from "graphology";
import louvainLib from "graphology-communities-louvain";
import fa2Lib from "graphology-layout-forceatlas2";

type Attrs = Record<string, unknown>;

export interface Graph {
  readonly order: number;
  readonly size: number;
  addNode(key: string, attrs?: Attrs): string;
  addEdge(a: string, b: string, attrs?: Attrs): string;
  hasNode(key: string): boolean;
  hasEdge(a: string, b: string): boolean;
  mergeNodeAttributes(key: string, attrs: Attrs): void;
  getNodeAttribute(key: string, name: string): unknown;
  getNodeAttributes(key: string): Attrs;
  forEachNode(fn: (key: string, attrs: Attrs) => void): void;
  forEachNeighbor(key: string, fn: (neighbour: string, attrs: Attrs) => void): void;
}

export const newGraph = (): Graph =>
  new (GraphLib as unknown as new (o: Attrs) => Graph)({
    type: "undirected",
    multi: false,
    allowSelfLoops: false,
  });

export const louvain = louvainLib as unknown as (
  g: Graph,
  o: { randomWalk: boolean; rng: () => number },
) => Record<string, number>;

export const forceAtlas2 = fa2Lib as unknown as {
  assign(g: Graph, o: { iterations: number; settings: Attrs }): void;
  inferSettings(g: Graph): Attrs;
};
