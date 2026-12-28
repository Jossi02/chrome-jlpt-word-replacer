import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const scripts = ['../data/dictionary.js', '../src/matcher.js', '../src/content.js']
  .map(path => readFileSync(new URL(path, import.meta.url), 'utf8'));
const n5Words = ['시간', '물고기', '할아버지', '수요일', '주머니', '아주머니', '이번달', '다음 주'];

function loadContent(initial, words = []) {
  const timers = [];
  const observers = [];
  let onChanged;
  const root = { nodes: [] };

  function appendWords(addedWords) {
    const nodes = addedWords.map(nodeValue => ({ nodeType: 3, nodeValue, replaced: false }));
    root.nodes.push(...nodes);
    return nodes;
  }
  appendWords(words);

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.observeCount = 0;
      this.disconnectCount = 0;
      observers.push(this);
    }
    observe() { this.observeCount++; }
    disconnect() { this.disconnectCount++; }
  }

  const context = {
    console,
    document: { documentElement: { classList: { toggle() {} } } },
    MutationObserver: FakeMutationObserver,
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
      return timers.length;
    },
    clearTimeout() {},
    chrome: {
      storage: {
        local: {
          get(defaults, callback) { callback({ ...defaults, ...initial }); }
        },
        onChanged: {
          addListener(listener) { onChanged = listener; }
        }
      }
    },
    KOJA: {
      scope: {
        getRoot: () => root,
        eachTextNode(root, visit) { root.nodes.filter(node => !node.replaced).forEach(visit); }
      },
      replacer: {
        applyMatches(node, picks) {
          node.replaced = true;
          return picks.length;
        },
        restoreAll(root) {
          for (const node of root.nodes) node.replaced = false;
        }
      },
      tooltip: { init() {} }
    }
  };
  context.window = context;
  vm.createContext(context);
  for (const source of scripts) vm.runInContext(source, context);

  return {
    timers,
    observers,
    replacedWords: () => root.nodes.filter(node => node.replaced).map(node => node.nodeValue),
    changeSetting(key, value) {
      onChanged({ [key]: { newValue: value } }, 'local');
    },
    appendAndRescan(addedWords) {
      observers.at(-1).callback([{ addedNodes: appendWords(addedWords) }]);
      assert.equal(timers.at(-1).delay, 300);
      timers.at(-1).callback();
    }
  };
}

test('disabled 전환 뒤 예약된 observer가 시작되지 않는다', () => {
  const app = loadContent({ enabled: true });
  assert.equal(app.timers.length, 4, 'scan 3회와 observer 시작이 예약돼야 한다');

  app.timers[0].callback(); // 첫 scan이 root를 정한다
  app.changeSetting('enabled', false);
  app.timers[3].callback(); // 이미 예약돼 있던 startObserver

  assert.equal(app.observers.length, 0);
});

test('disabled 상태에서 enabled로 바꾸면 observer가 정상 시작된다', () => {
  const app = loadContent({ enabled: false });
  assert.equal(app.observers.length, 0);

  app.changeSetting('enabled', true);

  assert.equal(app.observers.length, 1);
  assert.equal(app.observers[0].observeCount, 1);
});

for (const [density, expected] of [[0, []], [50, n5Words.filter((_, i) => i % 2 === 0)], [100, n5Words]]) {
  test(`밀도 ${density}%에서 최초 및 지연 스캔의 치환 단어가 같다`, () => {
    const app = loadContent({ density }, n5Words);

    for (const [i, delay] of [0, 1000, 2000].entries()) {
      assert.equal(app.timers[i].delay, delay);
      app.timers[i].callback();
      assert.deepEqual(app.replacedWords(), expected, `${delay}ms 스캔`);
    }
  });
}

test('observer 재스캔에서 새 단어만 기존 밀도 순서를 이어 간다', () => {
  const [first, skipped, third, , fifth, sixth, seventh, eighth] = n5Words;
  const app = loadContent({ density: 50 }, n5Words.slice(0, 5));
  app.timers[0].callback();
  app.timers[3].callback();
  assert.deepEqual(app.replacedWords(), [first, third, fifth]);

  // '생선'은 밀도로 건너뛴 '물고기'와 ID가 같아 후보 순서를 바꾸지 않는다.
  app.appendAndRescan([skipped, first, sixth, '생선', seventh, eighth]);
  assert.deepEqual(app.replacedWords(), [first, third, fifth, seventh]);

  app.appendAndRescan(['123']);
  assert.deepEqual(app.replacedWords(), [first, third, fifth, seventh]);
});

test('밀도·레벨·활성화 설정을 바꾸면 첫 등장부터 다시 선택한다', () => {
  const [first, second, third, fourth] = n5Words;
  const words = ['경제', first, second, third, fourth];
  const app = loadContent({ density: 50 }, words);
  app.timers[0].callback();
  assert.deepEqual(app.replacedWords(), [first, third]);

  app.changeSetting('density', 100);
  assert.deepEqual(app.replacedWords(), words.slice(1));
  app.changeSetting('density', 50);
  assert.deepEqual(app.replacedWords(), [first, third]);

  app.changeSetting('level', 'N3');
  const atN3 = ['경제', second, fourth];
  assert.deepEqual(app.replacedWords(), atN3);
  app.changeSetting('enabled', false);
  assert.deepEqual(app.replacedWords(), []);
  app.changeSetting('enabled', true);
  assert.deepEqual(app.replacedWords(), atN3);
});
