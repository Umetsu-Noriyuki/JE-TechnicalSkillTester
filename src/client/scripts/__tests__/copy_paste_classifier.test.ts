import { describe, expect, test } from 'vitest';
import { createEmptyCopyPasteBreakdown } from '../../../shared/types/copy_paste_breakdown';
import {
  classifyBlockedOperation,
  countCharacters,
  recordBlockedOperation,
} from '../copy_paste_classifier';

/** 指定した文字数の文字列を作る。 */
const textOfLength = (length: number): string => 'あ'.repeat(length);

describe('countCharacters', () => {
  test('【正常系】文字数を数える', () => {
    expect(countCharacters('SELECT')).toBe(6);
    expect(countCharacters('部署ごとの平均')).toBe(7);
  });

  test('【分岐】前後の空白・改行は数えず、途中の空白は数える', () => {
    expect(countCharacters('  a b \n')).toBe(3);
  });

  test('【分岐】絵文字（サロゲートペア）は1文字として数える', () => {
    expect(countCharacters('😀😀')).toBe(2);
  });

  test('【異常系】空文字・空白のみは0文字', () => {
    expect(countCharacters('')).toBe(0);
    expect(countCharacters(' \n\t')).toBe(0);
  });
});

describe('classifyBlockedOperation', () => {
  test.each([
    [1, '問題文10文字未満コピー'],
    [9, '問題文10文字未満コピー'],
    [10, '問題文10文字以上30文字未満コピー'],
    [29, '問題文10文字以上30文字未満コピー'],
    [30, '問題文30文字以上コピー'],
    [200, '問題文30文字以上コピー'],
  ])('【正常系】問題文のコピー %d文字 は「%s」', (length, expected) => {
    expect(classifyBlockedOperation({ type: 'questionTextCopy', text: textOfLength(length) })).toBe(
      expected,
    );
  });

  test.each([
    [1, '外部から10文字未満ペースト'],
    [9, '外部から10文字未満ペースト'],
    [10, '外部から10文字以上30文字未満ペースト'],
    [29, '外部から10文字以上30文字未満ペースト'],
    [30, '外部から30文字以上ペースト'],
    [200, '外部から30文字以上ペースト'],
  ])('【正常系】外部からのペースト %d文字 は「%s」', (length, expected) => {
    expect(classifyBlockedOperation({ type: 'externalPaste', text: textOfLength(length) })).toBe(
      expected,
    );
  });

  test('【分岐】前後の空白を除いた文字数で判定する（空白込みで10文字でも9文字なら10文字未満）', () => {
    expect(
      classifyBlockedOperation({ type: 'questionTextCopy', text: ` ${textOfLength(9)}` }),
    ).toBe('問題文10文字未満コピー');
  });

  test('【分岐】0文字（空の選択・文字列でない貼り付け）は区分なし', () => {
    expect(classifyBlockedOperation({ type: 'questionTextCopy', text: '' })).toBeUndefined();
    expect(classifyBlockedOperation({ type: 'externalPaste', text: '  ' })).toBeUndefined();
  });

  test('【分岐】問題文のコピー・外部からのペースト以外の操作は区分なし', () => {
    expect(classifyBlockedOperation({ type: 'other' })).toBeUndefined();
  });
});

describe('recordBlockedOperation', () => {
  test('【正常系】該当する区分の回数を1増やした新しい内訳を返し、元の内訳は変更しない', () => {
    const before = createEmptyCopyPasteBreakdown();

    const after = recordBlockedOperation(before, { type: 'externalPaste', text: textOfLength(30) });

    expect(after['外部から30文字以上ペースト']).toBe(1);
    expect(before['外部から30文字以上ペースト']).toBe(0);
  });

  test('【正常系】同じ区分の操作を繰り返すと回数が加算される', () => {
    const once = recordBlockedOperation(createEmptyCopyPasteBreakdown(), {
      type: 'questionTextCopy',
      text: 'abc',
    });
    const twice = recordBlockedOperation(once, { type: 'questionTextCopy', text: 'de' });

    expect(twice['問題文10文字未満コピー']).toBe(2);
  });

  test('【分岐】区分なしの操作の場合は元の内訳をそのまま返す', () => {
    const before = createEmptyCopyPasteBreakdown();

    expect(recordBlockedOperation(before, { type: 'other' })).toBe(before);
  });
});
