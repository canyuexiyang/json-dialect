import { describe, expect, it } from 'vitest';
import { convert } from '../../src/core/index.js';

const map = { force: 'map', target: 'json', strictOnly: true, minify: true } as const;
describe('Map 文本的边界和类型', () => {
  it('裸值中带空格的井号是数据，不会把同一行后续字段丢给注释或其他来源', () => {
    const text = '{a=100 #views, color= #fff, url=https://host/a#b?a=1&b=2, id=9007199254740993}';
    for (const opts of [map, { target: 'json', minify: true } as const]) {
      const r = convert(text, opts);
      expect(r.source).toBe('map');
      expect(r.output).toBe('{"a":"100 #views","color":"#fff","url":"https://host/a#b?a=1&b=2","id":9007199254740993}');
      expect(r.fixes).toEqual([]);
    }
  });

  it('保留行首、分隔项之后和根结构外的注释处理，井号前有等号时保留整段值', () => {
    const text = '# note\r{url= #abcdef, # after item\r\ntags=[#green, hello #world],\r# last line\nx=2} # end';
    const r = convert(text, map);
    expect(r.output).toBe('{"url":"#abcdef","tags":["#green","hello #world"],"x":2}');
    expect(r.fixes.filter(f => f.type === 'comment_stripped').map(f => f.before)).toEqual(['# note', '# after item', '# last line', '# end']);
    expect(r.values.at(-1)?.node.span).toMatchObject({ line: 5, col: 2 });
  });

  it('末行以井号开头的键或数组项不误当注释', () => {
    const r = convert('{tag=值, #id=0012, other=[#red, #blue], n=2}', map);
    expect(r.output).toBe('{"tag":"值","#id":12,"other":["#red","#blue"],"n":2}');
    expect(r.values[1]).toMatchObject({ path: '/~2id', raw: '0012' });
  });

  it('Map 的 None 作为普通文本，只有 null 和布尔字面量按不区分大小写推断', () => {
    const r = convert('{a=None, b=NoNe, c=NULL, d=TRUE, e="null", f="TRUE", n=NaN}', map);
    expect(r.output).toBe('{"a":"None","b":"NoNe","c":null,"d":true,"e":"null","f":"TRUE","n":"NaN"}');
  });

  it('数组根节点中的 Map 对象和嵌套数组按等号识别，双引号内部的等号不参与', () => {
    for (const text of ['[{x=1},{x=2}]', '[[{id=0012,enabled=true,missing=null}]]', '[[],{id=0007}]']) {
      const r = convert(text, { strictOnly: true, target: 'json', minify: true });
      expect(r.source).toBe('map');
      expect(r.output).toEqual(convert(text, map).output);
    }
    expect(convert('[{"a=b":"x=y"}]', { strictOnly: true }).source).toBe('json');
    expect(convert('[{"child":{"a":"b=c"}}]', { strictOnly: true }).source).toBe('json');
  });

  it('确认是 Map 时，缺少分隔符的项不被跨格式回退静默删除', () => {
    const r = convert('{x=1 #views, missing, y=2}');
    expect(r.status).toBe('error');
    expect(r.output).toBe('');
    expect(r.error?.kind).toBe('missing_colon');
  });
});
