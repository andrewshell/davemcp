import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

export const MODEL = process.env.EMBED_MODEL ?? 'Xenova/bge-small-en-v1.5';
// BGE models expect this prefix on queries, and nothing on passages.
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

env.cacheDir = process.env.MODEL_CACHE ?? 'models';

export type Embedder = {
  model: string;
  dims: number;
  passages(texts: string[]): Promise<Float32Array[]>;
  query(text: string): Promise<Float32Array>;
};

export async function loadEmbedder(): Promise<Embedder> {
  const fe: FeatureExtractionPipeline = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
  const run = async (texts: string[]) => {
    const out = await fe(texts, { pooling: 'cls', normalize: true });
    const [n, dims] = out.dims as [number, number];
    const data = out.data as Float32Array;
    return Array.from({ length: n }, (_, i) => data.slice(i * dims, (i + 1) * dims));
  };
  const [probe] = await run(['probe']);
  return {
    model: MODEL,
    dims: probe.length,
    passages: run,
    query: async (text) => (await run([QUERY_PREFIX + text]))[0],
  };
}
