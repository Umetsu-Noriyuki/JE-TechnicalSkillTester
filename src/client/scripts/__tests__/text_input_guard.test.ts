// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  BLOCKED_OPERATION_MESSAGE,
  applyCopyGuard,
  applyTextInputGuard,
  createBlockedOperationNotice,
  isBlockedShortcutKey,
  isSelectionInElement,
  type BlockedOperation,
  type ShortcutKeyState,
} from '../text_input_guard';

const keyState = (overrides: Partial<ShortcutKeyState>): ShortcutKeyState => ({
  key: 'a',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...overrides,
});

/** jsdom は ClipboardEvent / DataTransfer を実装していないため、getData だけを持つ疑似オブジェクトを付与する。 */
const withTransferText = <T extends Event>(
  event: T,
  property: 'clipboardData' | 'dataTransfer',
  text: string,
): T => {
  Object.defineProperty(event, property, { value: { getData: () => text } });
  return event;
};

const selectContentsOf = (node: Node): void => {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
};

describe('isBlockedShortcutKey', () => {
  test.each(['c', 'x', 'a', 'z', 'y'])('【禁止】Ctrl+%s は抑止対象', (key) => {
    expect(isBlockedShortcutKey(keyState({ key, ctrlKey: true }))).toBe(true);
  });

  test.each(['c', 'x', 'a', 'z', 'y'])('【禁止】Cmd(Meta)+%s は抑止対象（macOS）', (key) => {
    expect(isBlockedShortcutKey(keyState({ key, metaKey: true }))).toBe(true);
  });

  test('【禁止】CapsLock等で大文字になっていても抑止対象（Ctrl+C）', () => {
    expect(isBlockedShortcutKey(keyState({ key: 'C', ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  test('【禁止】Ctrl+Insert（コピー）は抑止対象', () => {
    expect(isBlockedShortcutKey(keyState({ key: 'Insert', ctrlKey: true }))).toBe(true);
  });

  test('【分岐】Ctrl+V は貼り付け内容を読み取るため keydown では抑止しない（pasteイベントで抑止する）', () => {
    expect(isBlockedShortcutKey(keyState({ key: 'v', ctrlKey: true }))).toBe(false);
    expect(isBlockedShortcutKey(keyState({ key: 'v', metaKey: true }))).toBe(false);
  });

  test('【分岐】Shift+Insert は貼り付け内容を読み取るため keydown では抑止しない（pasteイベントで抑止する）', () => {
    expect(isBlockedShortcutKey(keyState({ key: 'Insert', shiftKey: true }))).toBe(false);
  });

  test('【許可】修飾キーなしの文字入力は抑止しない', () => {
    expect(isBlockedShortcutKey(keyState({ key: 'c' }))).toBe(false);
  });

  test('【許可】修飾キーなしのInsertは抑止しない', () => {
    expect(isBlockedShortcutKey(keyState({ key: 'Insert' }))).toBe(false);
  });

  test.each(['Backspace', 'ArrowLeft', 'Tab', 'Enter', 'b'])(
    '【許可】Ctrlと組み合わせても対象外のキー（%s）は抑止しない',
    (key) => {
      expect(isBlockedShortcutKey(keyState({ key, ctrlKey: true }))).toBe(false);
    },
  );
});

describe('applyTextInputGuard', () => {
  let textarea: HTMLTextAreaElement;
  let onBlocked: ReturnType<typeof vi.fn<(operation: BlockedOperation) => void>>;

  beforeEach(() => {
    textarea = document.createElement('textarea');
    onBlocked = vi.fn<(operation: BlockedOperation) => void>();
    applyTextInputGuard(textarea, onBlocked);
  });

  const dispatch = (event: Event): Event => {
    textarea.dispatchEvent(event);
    return event;
  };

  test('【禁止】pasteを抑止し、貼り付けようとした文字列をexternalPasteとして通知する', () => {
    const event = dispatch(
      withTransferText(
        new Event('paste', { bubbles: true, cancelable: true }),
        'clipboardData',
        '外部の文章',
      ),
    );

    expect(event.defaultPrevented).toBe(true);
    expect(textarea.value).toBe('');
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
      type: 'externalPaste',
      text: '外部の文章',
    });
  });

  test('【異常系】クリップボードの内容を取得できないpasteは、空文字のexternalPasteとして通知する', () => {
    const event = dispatch(new Event('paste', { bubbles: true, cancelable: true }));

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'externalPaste', text: '' });
  });

  test.each(['drop', 'contextmenu'])('【禁止】%s を抑止し、otherとして通知する', (type) => {
    const event = dispatch(new Event(type, { bubbles: true, cancelable: true }));

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'other' });
  });

  test('【禁止】dragoverは抑止するが、ドラッグ中に連続発生するため回数には数えない', () => {
    const event = dispatch(new Event('dragover', { bubbles: true, cancelable: true }));

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  test('【禁止】beforeinput（insertFromPaste）を抑止し、externalPasteとして通知する', () => {
    const event = dispatch(
      withTransferText(
        new InputEvent('beforeinput', {
          inputType: 'insertFromPaste',
          bubbles: true,
          cancelable: true,
        }),
        'dataTransfer',
        'abc',
      ),
    );

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'externalPaste', text: 'abc' });
  });

  test('【禁止】beforeinput（insertFromDrop）を抑止し、otherとして通知する', () => {
    const event = dispatch(
      new InputEvent('beforeinput', {
        inputType: 'insertFromDrop',
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'other' });
  });

  test('【許可】通常の文字入力によるbeforeinput（insertText）は抑止しない', () => {
    const event = dispatch(
      new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: 'a',
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(event.defaultPrevented).toBe(false);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  test('【禁止】Ctrl+Cのkeydownを抑止し、otherとして通知する', () => {
    const event = dispatch(
      new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }),
    );

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'other' });
  });

  test('【分岐】Ctrl+Vのkeydownは抑止も通知もしない（続くpasteイベントで抑止・通知する）', () => {
    const event = dispatch(
      new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }),
    );

    expect(event.defaultPrevented).toBe(false);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  test('【禁止】キーの押しっぱなし（repeat）は抑止するが、回数には数えない', () => {
    const event = dispatch(
      new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        repeat: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  test.each(['a', 'Backspace', 'ArrowLeft', 'Tab'])(
    '【許可】通常のキー入力（%s）は抑止しない',
    (key) => {
      const event = dispatch(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );

      expect(event.defaultPrevented).toBe(false);
      expect(onBlocked).not.toHaveBeenCalled();
    },
  );
});

describe('isSelectionInElement', () => {
  let questionText: HTMLParagraphElement;
  let otherText: HTMLParagraphElement;

  beforeEach(() => {
    questionText = document.createElement('p');
    questionText.textContent = '問題文です';
    otherText = document.createElement('p');
    otherText.textContent = '選択肢です';
    document.body.append(questionText, otherText);
  });

  afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
  });

  test('【正常系】選択範囲が要素内にある場合はtrue', () => {
    selectContentsOf(questionText);

    expect(isSelectionInElement(document.getSelection(), questionText)).toBe(true);
  });

  test('【正常系】選択範囲が別の要素にある場合はfalse', () => {
    selectContentsOf(otherText);

    expect(isSelectionInElement(document.getSelection(), questionText)).toBe(false);
  });

  test('【分岐】選択範囲が要素をまたいで一部でも含む場合はtrue', () => {
    selectContentsOf(document.body);

    expect(isSelectionInElement(document.getSelection(), questionText)).toBe(true);
  });

  test('【分岐】選択範囲がない場合はfalse', () => {
    document.getSelection()?.removeAllRanges();

    expect(isSelectionInElement(document.getSelection(), questionText)).toBe(false);
  });

  test('【異常系】selectionがnullの場合はfalse', () => {
    expect(isSelectionInElement(null, questionText)).toBe(false);
  });
});

describe('applyCopyGuard', () => {
  let container: HTMLDivElement;
  let questionText: HTMLParagraphElement;
  let choiceText: HTMLSpanElement;
  let onBlocked: ReturnType<typeof vi.fn<(operation: BlockedOperation) => void>>;

  beforeEach(() => {
    container = document.createElement('div');
    questionText = document.createElement('p');
    questionText.textContent = '次のSQLを書き換えてください';
    choiceText = document.createElement('span');
    choiceText.textContent = '選択肢A';
    container.append(questionText, choiceText);
    document.body.appendChild(container);
    onBlocked = vi.fn<(operation: BlockedOperation) => void>();
    applyCopyGuard(container, questionText, onBlocked);
  });

  afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
  });

  test.each(['copy', 'cut'])(
    '【禁止】問題文を選択した %s を抑止し、選択した文字列をquestionTextCopyとして通知する',
    (type) => {
      selectContentsOf(questionText);

      const event = new Event(type, { bubbles: true, cancelable: true });
      questionText.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
        type: 'questionTextCopy',
        text: '次のSQLを書き換えてください',
      });
    },
  );

  test('【分岐】問題文以外（選択肢）を選択したcopyは抑止し、otherとして通知する', () => {
    selectContentsOf(choiceText);

    const event = new Event('copy', { bubbles: true, cancelable: true });
    choiceText.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'other' });
  });

  test('【分岐】何も選択していないcopyは抑止し、otherとして通知する', () => {
    const event = new Event('copy', { bubbles: true, cancelable: true });
    container.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'other' });
  });

  test('【禁止】dragstartを抑止し、otherとして通知する', () => {
    const event = new Event('dragstart', { bubbles: true, cancelable: true });
    questionText.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onBlocked).toHaveBeenCalledExactlyOnceWith({ type: 'other' });
  });

  test('【許可】対象外のイベント（click）は抑止しない', () => {
    const event = new Event('click', { bubbles: true, cancelable: true });
    container.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(onBlocked).not.toHaveBeenCalled();
  });
});

describe('createBlockedOperationNotice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('【正常系】案内文を含む要素を非表示状態で作成する', () => {
    const notice = createBlockedOperationNotice();

    expect(notice.element.textContent).toBe(BLOCKED_OPERATION_MESSAGE);
    expect(notice.element.className).toBe('quiz-guard-message');
    expect(notice.element.style.display).toBe('none');
  });

  test('【正常系】show()で表示し、一定時間経過後に非表示へ戻す', () => {
    const notice = createBlockedOperationNotice();

    notice.show();
    expect(notice.element.style.display).toBe('');

    vi.advanceTimersByTime(4000);
    expect(notice.element.style.display).toBe('none');
  });

  test('【分岐】表示中に再度show()すると表示時間を延長する', () => {
    const notice = createBlockedOperationNotice();

    notice.show();
    vi.advanceTimersByTime(3000);
    notice.show();
    vi.advanceTimersByTime(3000);
    expect(notice.element.style.display).toBe('');

    vi.advanceTimersByTime(1000);
    expect(notice.element.style.display).toBe('none');
  });
});
