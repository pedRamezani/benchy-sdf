/** The boat's options, as benchy() takes them. */

/** The options of benchy() in Python. The names are used in the data file and the URL. */
export const MODELS = {
  original: { text: true, filled: false }, no_text: { text: false, filled: false },
  filled: { text: true, filled: true }, filled_no_text: { text: false, filled: true }
};
export type Model = keyof typeof MODELS;
export const modelWith = (text: boolean, filled: boolean) =>
  (Object.keys(MODELS) as Model[]).find((m) => MODELS[m].text === text && MODELS[m].filled === filled)!;
export const start = (model: Model) =>
  `benchy(${[!MODELS[model].text && 'text=False', MODELS[model].filled && 'filled=True'].filter(Boolean).join(', ')})`;
