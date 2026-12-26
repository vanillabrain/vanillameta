import { parseArtifactAnswer } from './ai-artifact-answer';

const HTML = '<h1>설문</h1>\n<pre>\n```\ncode\n```\n</pre>';
const html = (html: string) => ({ kind: 'html', title: '설문', content: { html } });
const doc = (markdown: string) => ({ kind: 'document', title: '설문', content: { markdown } });

describe('parseArtifactAnswer', () => {
  it.each([
    ['the asked shape', `kind: html\ntitle: 설문\n---\n${HTML}`],
    ['a blank line before the separator', `kind: html\ntitle: 설문\n\n---\n\n${HTML}`],
    ['a leading separator', `---\nkind: html\ntitle: 설문\n---\n${HTML}`],
    ['words before the header', `Here it is:\n\nkind: html\ntitle: 설문\n---\n${HTML}`],
    ['a fence around everything', `\`\`\`\nkind: html\ntitle: 설문\n---\n${HTML}\n\`\`\``],
    ['a fence around the body', `kind: html\ntitle: 설문\n---\n\`\`\`html\n${HTML}\n\`\`\``],
    [
      'a remark after the fenced body',
      `kind: html\ntitle: 설문\n---\n\`\`\`html\n${HTML}\n\`\`\`\n\nI used sample data.`,
    ],
    ['Windows line ends', `kind: html\r\ntitle: 설문\r\n---\r\n${HTML.replace(/\n/g, '\r\n')}`],
  ])('reads a page from %s', (_, answer) => {
    expect(parseArtifactAnswer(answer)).toEqual(html(HTML));
  });

  it.each([
    ['starts and ends with code blocks', '```js\na\n```\n\n글\n\n```js\nb\n```'],
    ['is one code block', '```js\na\n```'],
    ['has a rule in it', '위\n\n---\n\n아래'],
    ['ends with a code block', '글\n\n```\na\n```'],
  ])('keeps a document that %s as written', (_, body) => {
    expect(parseArtifactAnswer(`kind: document\ntitle: 설문\n---\n${body}`)).toEqual(doc(body));
    const wrapped = `\`\`\`markdown\n${body}\n\`\`\``;
    expect(parseArtifactAnswer(`kind: document\ntitle: 설문\n---\n${wrapped}`)).toEqual(doc(body));
    expect(
      parseArtifactAnswer(`\`\`\`\nkind: document\ntitle: 설문\n---\n${body}\n\`\`\``),
    ).toEqual(doc(body));
  });

  it('keeps a document that opens with a markdown block and ends with another block', () => {
    const body = '```markdown\n# 제목\n```\n\n위처럼 쓴다.\n\n```js\nb\n```';
    expect(parseArtifactAnswer(`kind: document\ntitle: 설문\n---\n${body}`)).toEqual(doc(body));
  });

  it.each([
    ['```', '# 회의록\n\n내용'],
    ['```', '글\n\n```js\na\n```'],
    ['````', '글\n\n```\na\n```'],
  ])('drops a remark after a document wrapped whole in %s', (fence, body) => {
    const answer = `${fence}\nkind: document\ntitle: 설문\n---\n${body}\n${fence}\n\n예시 데이터입니다.`;
    expect(parseArtifactAnswer(answer)).toEqual(doc(body));
  });

  it.each(['# a\n\ntext', '# a\n\n```\nx\n```\n\nEND', '# a\n\n```\nx\n```'])(
    'keeps the whole document %j when only the header is in a fence',
    body => {
      const answer = `\`\`\`\nkind: document\ntitle: 설문\n---\n\`\`\`\n\n${body}`;
      expect(parseArtifactAnswer(answer)).toEqual(doc(body));
    },
  );

  it('takes a longer fence off a document and a page', () => {
    const body = '글\n\n```\na\n```';
    const wrapped = (kind: string, inner: string, language: string) =>
      `kind: ${kind}\ntitle: 설문\n---\n\`\`\`\`${language}\n${inner}\n\`\`\`\``;
    expect(parseArtifactAnswer(wrapped('document', body, 'markdown'))).toEqual(doc(body));
    expect(parseArtifactAnswer(wrapped('html', HTML, 'html'))).toEqual(html(HTML));
  });

  it.each([
    ['no header', '<h1>x</h1>'],
    ['no body', 'kind: html\ntitle: x\n---\n'],
    ['no title', 'kind: html\ntitle:\n---\n<p>x</p>'],
    ['an unknown kind', 'kind: pdf\ntitle: x\n---\nx'],
    ['a sheet that is not JSON', 'kind: sheet\ntitle: x\n---\nx'],
  ])('refuses %s', (_, answer) => {
    expect(parseArtifactAnswer(answer)).toBeNull();
  });
});
