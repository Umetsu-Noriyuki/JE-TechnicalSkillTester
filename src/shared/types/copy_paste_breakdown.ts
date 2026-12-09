/**
 * コピー・ペースト内訳（9-5章, 11-2章 V列）の区分。
 * 「受験結果」シートV列のJSONのキーとしてそのまま使うため、シートを直接見ても読める日本語とする。
 * 並び順はV列のJSON・閲覧画面・PDFの表示順となる。
 */
export const COPY_PASTE_CATEGORIES = [
  '問題文10文字未満コピー',
  '問題文10文字以上30文字未満コピー',
  '問題文30文字以上コピー',
  '外部から10文字未満ペースト',
  '外部から10文字以上30文字未満ペースト',
  '外部から30文字以上ペースト',
] as const;

export type CopyPasteCategory = (typeof COPY_PASTE_CATEGORIES)[number];

/** 区分ごとの回数。 */
export type CopyPasteBreakdown = Readonly<Record<CopyPasteCategory, number>>;

/**
 * 全区分について回数を求め、内訳を組み立てる。
 * Object.fromEntries はキーの型を string に広げるため、全区分を網羅していることが
 * COPY_PASTE_CATEGORIES から保証されるこの関数内に限って型アサーションを使う。
 */
const buildBreakdown = (countOf: (category: CopyPasteCategory) => number): CopyPasteBreakdown =>
  Object.fromEntries(
    COPY_PASTE_CATEGORIES.map((category) => [category, countOf(category)]),
  ) as Record<CopyPasteCategory, number>;

/** 全区分が0回の内訳を作成する。 */
export const createEmptyCopyPasteBreakdown = (): CopyPasteBreakdown => buildBreakdown(() => 0);

/** 指定した区分の回数を1増やした新しい内訳を返す（元の内訳は変更しない）。 */
export const incrementCopyPasteBreakdown = (
  breakdown: CopyPasteBreakdown,
  category: CopyPasteCategory,
): CopyPasteBreakdown => ({ ...breakdown, [category]: breakdown[category] + 1 });

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/**
 * クライアントからの送信値・シートから読み取った値を、内訳として正規化する。
 * オブジェクトでない場合は全区分0、各区分の値が0以上の整数でない場合はその区分を0とする。
 * 未知のキーは取り除き、区分の並び順（COPY_PASTE_CATEGORIES）で返す。
 */
export const normalizeCopyPasteBreakdown = (value: unknown): CopyPasteBreakdown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return createEmptyCopyPasteBreakdown();
  }
  const entries = new Map(Object.entries(value));
  return buildBreakdown((category) => {
    const count = entries.get(category);
    return isNonNegativeInteger(count) ? count : 0;
  });
};
