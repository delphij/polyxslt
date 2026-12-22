// Behavior not covered by the xsltproc comparison: features deliberately left out of 1.0,
// and the public API.
import { describe, expect, test } from 'vitest';
import { Code, compileStylesheet, transform, XSLTError, XSLTProcessor } from '../src/index';

const parse = (s: string) => new DOMParser().parseFromString(s, 'application/xml');
const sheet = (body: string, top = '') =>
  parse(
    `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">${top}` +
      `<xsl:template match="/">${body}</xsl:template></xsl:stylesheet>`,
  );
const source = parse('<doc><a>1</a></doc>');

function code(f: () => unknown): Code | undefined {
  try {
    f();
  } catch (e) {
    if (e instanceof XSLTError) return e.code;
    throw e;
  }
  return undefined;
}

describe('features outside 1.0 are rejected as unsupported', () => {
  const elements: [string, Document][] = [
    ['xsl:import', sheet('', '<xsl:import href="x.xsl"/>')],
    ['xsl:key', sheet('', '<xsl:key name="k" match="a" use="."/>')],
    ['xsl:param', sheet('', '<xsl:param name="p"/>')],
    ['xsl:strip-space', sheet('', '<xsl:strip-space elements="*"/>')],
    ['xsl:call-template', sheet('<xsl:call-template name="t"/>')],
    ['xsl:number', sheet('<xsl:number/>')],
    ['an element that XSLT 1.0 does not have', sheet('<xsl:sequence select="1"/>')],
  ];
  for (const [name, doc] of elements) {
    test(name, () => expect(code(() => compileStylesheet(doc))).toBe(Code.UnknownInstruction));
  }

  const cases: [string, Document][] = [
    ['mode', sheet('<xsl:apply-templates mode="m"/>')],
    ['use-attribute-sets', sheet('<p xsl:use-attribute-sets="s"/>')],
    ['output method', sheet('', '<xsl:output method="xhtml"/>')],
  ];
  for (const [name, doc] of cases) {
    test(name, () => expect(code(() => compileStylesheet(doc))).toBe(Code.Unsupported));
  }

  test('namespace axis', () => {
    const s = sheet('<xsl:value-of select="count(doc/namespace::*)"/>');
    expect(code(() => transform(s, source))).toBe(Code.Unsupported);
  });
});

test('deep recursion stops at the template depth limit', () => {
  const s = parse(
    '<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">' +
      '<xsl:template match="/"><xsl:apply-templates select="."/></xsl:template></xsl:stylesheet>',
  );
  expect(code(() => transform(s, source))).toBe(Code.Limit);
});

test('a compiled stylesheet can be reused', () => {
  const s = compileStylesheet(sheet('<p><xsl:value-of select="doc/a"/></p>'));
  const a = transform(s, source);
  const b = transform(s, parse('<doc><a>2</a></doc>'));
  expect(a.textContent).toBe('1');
  expect(b.textContent).toBe('2');
});

test('xsl:copy-of counts every copied node against the limit', () => {
  const s = sheet('<out><xsl:copy-of select="/"/></out>');
  const big = parse(`<doc>${'<a>1</a>'.repeat(50)}</doc>`);
  expect(transform(s, big, { maxNodes: 200 }).querySelectorAll('a').length).toBe(50);
  expect(code(() => transform(s, big, { maxNodes: 60 }))).toBe(Code.Limit);
});

test('result nodes belong to the given document', () => {
  const owner = document.implementation.createHTMLDocument('');
  const f = transform(sheet('<html><body><p>x</p></body></html>'), source, { document: owner });
  expect(f.ownerDocument).toBe(owner);
  expect(f.querySelector('p')?.namespaceURI).toBe('http://www.w3.org/1999/xhtml');
});

describe('XSLTProcessor', () => {
  const style = (out: string, body: string) =>
    parse(
      `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">` +
        `<xsl:output method="${out}"/><xsl:template match="/">${body}</xsl:template></xsl:stylesheet>`,
    );

  test('transformToFragment', () => {
    const p = new XSLTProcessor();
    p.importStylesheet(style('html', '<p><xsl:value-of select="doc/a"/></p>'));
    const f = p.transformToFragment(source, document);
    expect(f?.querySelector('p')?.textContent).toBe('1');
    expect(f?.ownerDocument).toBe(document);
  });

  test('transformToDocument with each output method', () => {
    const p = new XSLTProcessor();
    p.importStylesheet(style('html', '<html><body><p>h</p></body></html>'));
    const h = p.transformToDocument(source);
    expect(h?.documentElement.namespaceURI).toBe('http://www.w3.org/1999/xhtml');
    expect(h?.body.textContent).toContain('h');

    p.importStylesheet(style('html', '<h1>title</h1><p>body</p>'));
    const fragDoc = p.transformToDocument(source);
    expect(fragDoc?.documentElement.localName).toBe('html');
    expect(fragDoc?.body.querySelector('h1')?.textContent).toBe('title');
    expect(fragDoc?.body.querySelector('p')?.textContent).toBe('body');

    p.importStylesheet(style('xml', '<r><x/></r>'));
    const x = p.transformToDocument(source);
    expect(x?.documentElement.localName).toBe('r');
    expect(x?.documentElement.namespaceURI).toBeNull();

    p.importStylesheet(
      style('xml', '<xsl:text>  </xsl:text><r><x/></r><xsl:text>&#10;</xsl:text>'),
    );
    expect(p.transformToDocument(source)?.documentElement.localName).toBe('r');

    p.importStylesheet(style('text', 'plain'));
    expect(p.transformToDocument(source)?.body.textContent).toBe('plain');
  });

  test('failures return null', () => {
    const p = new XSLTProcessor();
    expect(p.transformToFragment(source, document)).toBeNull();
    p.importStylesheet(style('html', '<xsl:value-of select="$undefined"/>'));
    expect(p.transformToFragment(source, document)).toBeNull();
  });

  test('parameters are stored', () => {
    const p = new XSLTProcessor();
    p.setParameter(null, 'a', 1);
    expect(p.getParameter(null, 'a')).toBe(1);
    p.removeParameter(null, 'a');
    expect(p.getParameter(null, 'a')).toBeNull();
  });
});

describe('strict mode', () => {
  const data = parse(
    `<doc><url>javascript:alert(1)</url><url> Java&#9;Script:alert(1)</url><url>data:text/html,x</url>` +
      `<url>data:image/png;base64,AA==</url><url>/ok</url>` +
      `<html>&lt;p onclick="x()"&gt;a&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;&lt;img src=x onerror=x()&gt;` +
      `&lt;template&gt;&lt;script&gt;x()&lt;/script&gt;&lt;/template&gt;</html></doc>`,
  );
  const s = sheet(
    `<html><head><base href="/"/><meta http-equiv="refresh" content="0"/><script>x()</script></head>` +
      `<body><xsl:for-each select="doc/url"><a href="{.}" onclick="{.}">u</a></xsl:for-each>` +
      `<a href="javascript:void(0)">literal</a><iframe src="/f"/><object data="/o"/>` +
      `<svg><a href="/s"><animate attributeName="href" to="javascript:x()"/><set attributeName="href"/></a></svg>` +
      `<form action="javascript:x()"><button formaction="/b">b</button></form>` +
      `<div id="doe"><xsl:value-of select="doc/html" disable-output-escaping="yes"/></div></body></html>`,
  );

  test('removes active content', () => {
    const f = transform(s, data, { strict: true });
    for (const name of [
      'script',
      'iframe',
      'object',
      'base',
      'meta[http-equiv]',
      'animate',
      'set',
    ]) {
      expect(f.querySelector(name)).toBeNull();
    }
    const html = new XMLSerializer().serializeToString(f).toLowerCase();
    for (const bad of ['onclick', 'onerror', 'javascript:', 'text/html'])
      expect(html).not.toContain(bad);
    // A leading space is escaped as %20 by the html output method, which leaves a harmless
    // relative URL.
    const hrefs = [...f.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      null,
      '%20Java\tScript:alert(1)',
      null,
      'data:image/png;base64,AA==',
      '/ok',
      null,
      '/s',
    ]);
    expect(f.querySelector('button')?.getAttribute('formaction')).toBe('/b');
    expect(f.querySelector('#doe p')?.textContent).toBe('a');
    expect(f.querySelector('#doe img')?.getAttribute('src')).toBe('x');
    const template = f.querySelector('#doe template') as HTMLTemplateElement | null;
    expect(template?.content.querySelector('script')).toBeNull();
  });

  test('is off by default', () => {
    const f = transform(s, data);
    expect(f.querySelector('script')).not.toBeNull();
    expect(f.querySelector('a')?.getAttribute('href')).toBe('javascript:alert(1)');
  });

  const svgData = 'data:image/svg+xml;base64,PHN2Zy8+';

  test('allows data:image/svg+xml only in image contexts', () => {
    const svgSheet = sheet(
      `<html><head>` +
        `<link rel="icon" href="${svgData}"/>` +
        `<link rel="shortcut icon" href="${svgData}"/>` +
        `<link rel="shortcut&#xA0;icon" href="${svgData}"/>` +
        `<link rel="stylesheet" href="${svgData}"/>` +
        `<link rel="icon stylesheet" href="${svgData}"/>` +
        `</head><body>` +
        `<img src="${svgData}"/>` +
        `<input type="image" src="${svgData}"/>` +
        `<video poster="${svgData}"/>` +
        `<a href="${svgData}">svg</a>` +
        `<svg xmlns:xlink="http://www.w3.org/1999/xlink">` +
        `<use href="${svgData}"/><use xlink:href="${svgData}"/><use href="#icon"/>` +
        `<image href="${svgData}"/><feImage href="${svgData}"/><path d="M0 0"/></svg>` +
        `</body></html>`,
    );
    const f = transform(svgSheet, data, { strict: true });
    expect([...f.querySelectorAll('link')].map((l) => l.getAttribute('href'))).toEqual([
      svgData,
      svgData,
      null,
      null,
      null,
    ]);
    expect(f.querySelector('img')?.getAttribute('src')).toBe(svgData);
    expect(f.querySelector('input')?.getAttribute('src')).toBe(svgData);
    expect(f.querySelector('video')?.getAttribute('poster')).toBe(svgData);
    expect(f.querySelector('a')?.getAttribute('href')).toBeNull();
    const uses = [...f.querySelectorAll('use')].map((u) => [
      u.getAttribute('href'),
      u.getAttributeNS('http://www.w3.org/1999/xlink', 'href'),
    ]);
    expect(uses).toEqual([
      [null, null],
      [null, null],
      ['#icon', null],
    ]);
    expect(f.querySelector('image')?.getAttribute('href')).toBe(svgData);
    expect(f.querySelector('feImage')?.getAttribute('href')).toBe(svgData);
    expect(f.querySelector('path')).not.toBeNull();
  });

  test('ignores namespaced rel when checking link[rel=icon]', () => {
    const nsLinkSheet = sheet(
      `<link xmlns="http://www.w3.org/1999/xhtml" href="${svgData}">` +
        `<xsl:attribute name="rel" namespace="urn:x">icon</xsl:attribute>` +
        `<xsl:attribute name="rel">stylesheet</xsl:attribute></link>`,
      `<xsl:output method="xml"/>`,
    );
    expect(
      transform(nsLinkSheet, data, { strict: true }).querySelector('link')?.getAttribute('href'),
    ).toBeNull();
  });

  test('strips case-variant http-equiv in xml output', () => {
    const xmlSheet = sheet(
      `<doc><meta HTTP-EQUIV="refresh" content="0"/>` +
        `<meta name="viewport" content="width=device-width"/></doc>`,
      `<xsl:output method="xml"/>`,
    );
    const f = transform(xmlSheet, data, { strict: true });
    expect(f.querySelectorAll('meta')).toHaveLength(1);
    expect(f.querySelector('meta')?.getAttribute('name')).toBe('viewport');
  });
});

test('the result node limit', () => {
  const s = sheet(
    '<xsl:for-each select="//node()"><p><xsl:value-of select="."/></p></xsl:for-each>',
  );
  expect(transform(s, source, { maxNodes: 100 }).childNodes.length).toBeGreaterThan(0);
  expect(code(() => transform(s, source, { maxNodes: 3 }))).toBe(Code.Limit);
});

test('xsl:copy-of omits xmlns declarations in html output', () => {
  const atom = parse(
    `<entry xmlns="http://www.w3.org/2005/Atom">` +
      `<content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml" class="body"><p>hi</p></div></content>` +
      `</entry>`,
  );
  const s = sheet(
    `<html><body><xsl:copy-of select="/*/*/*"/></body></html>`,
    `<xsl:output method="html"/>`,
  );
  const div = transform(s, atom).querySelector('div');
  expect(div?.getAttribute('class')).toBe('body');
  expect(div?.getAttribute('xmlns')).toBeNull();
  expect([...(div?.attributes ?? [])].map((a) => a.name)).toEqual(['class']);
});

test('positional pattern on a detached element does not throw', () => {
  const s = parse(
    `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">` +
      `<xsl:template match="item[1]">matched</xsl:template>` +
      `</xsl:stylesheet>`,
  );
  const el = document.implementation.createDocument(null, null).createElement('item');
  el.textContent = 'fallback';
  expect(transform(s, el).textContent).toBe('fallback');
});

test('id() reflects DOM mutations across transforms and finds a detached root element', () => {
  const s = compileStylesheet(
    parse(
      `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">` +
        `<xsl:template match="/ | item"><xsl:value-of select="concat('id:', id('x'))"/></xsl:template>` +
        `</xsl:stylesheet>`,
    ),
  );
  const doc = parse(`<doc><a xml:id="x">before</a></doc>`);
  expect(transform(s, doc).textContent).toBe('id:before');
  const b = doc.createElement('b');
  b.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:id', 'x');
  b.textContent = 'after';
  doc.documentElement.replaceChildren(b);
  expect(transform(s, doc).textContent).toBe('id:after');

  const detached = doc.createElement('item');
  detached.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:id', 'x');
  detached.textContent = 'root';
  expect(transform(s, detached).textContent).toBe('id:root');
});

test('rejects duplicate global variables and falls back on non-numeric template priority', () => {
  const dup = sheet('', `<xsl:variable name="a" select="1"/><xsl:variable name="a" select="2"/>`);
  expect(code(() => compileStylesheet(dup))).toBe(Code.Redefinition);

  // Non-numeric priority falls back to the pattern's default priority (0 for `a`), beating
  // `*` (-0.5) and losing to an explicit higher priority (1).
  const a = source.documentElement.firstElementChild as Element;
  const s1 = parse(
    `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">` +
      `<xsl:template match="a" priority="abc">default</xsl:template>` +
      `<xsl:template match="*">wild</xsl:template>` +
      `</xsl:stylesheet>`,
  );
  expect(transform(s1, a).textContent).toBe('default');

  const s2 = parse(
    `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">` +
      `<xsl:template match="a" priority="1">high</xsl:template>` +
      `<xsl:template match="a" priority="abc">default</xsl:template>` +
      `</xsl:stylesheet>`,
  );
  expect(transform(s2, a).textContent).toBe('high');
});

test('xsl:element and xsl:attribute strip prefix when namespace is empty', () => {
  const s = sheet(
    `<xsl:element name="p:box" namespace="">` +
      `<xsl:attribute name="p:id" namespace="">1</xsl:attribute>` +
      `</xsl:element>`,
    `<xsl:output method="xml"/>`,
  );
  const el = transform(s, source).firstElementChild;
  expect(el?.namespaceURI).toBeNull();
  expect(el?.nodeName).toBe('box');
  expect(el?.getAttributeNS(null, 'id')).toBe('1');
});

test('wildcard function name is rejected as an XPath syntax error', () => {
  const s = parse(
    `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:p="urn:p">` +
      `<xsl:template match="/"><xsl:value-of select="p:*()"/></xsl:template>` +
      `</xsl:stylesheet>`,
  );
  expect(code(() => compileStylesheet(s))).toBe(Code.XPathSyntax);
});

// Scanning on after the first unclosed brace takes quadratic time, ten seconds or more here.
test('an attribute value template with many unclosed braces is rejected quickly', () => {
  const doc = sheet('<p title=""/>');
  const p = doc.getElementsByTagName('p')[0];
  expect(p).toBeDefined();
  for (const bad of [
    `{${'"{"'.repeat(40_000)}`,
    `{${"'{'".repeat(40_000)}`,
    '{!'.repeat(40_000),
    '{"unclosed}',
    "{'unclosed}",
  ]) {
    (p as Element).setAttribute('title', bad);
    expect(code(() => compileStylesheet(doc))).toBe(Code.BadAvt);
  }
}, 2000);

test('attribute value template edge cases', () => {
  const attr = (value: string) => {
    const doc = sheet('<p title=""/>');
    const p = doc.getElementsByTagName('p')[0];
    expect(p).toBeDefined();
    (p as Element).setAttribute('title', value);
    return doc;
  };
  const render = (value: string) =>
    transform(attr(value), source).firstElementChild?.getAttribute('title');

  expect(render('')).toBe('');
  expect(render('{{a}}')).toBe('{a}');
  expect(render('{{{1}}}')).toBe('{1}');
  expect(render(`{"a}'b"}`)).toBe("a}'b");
  expect(render(`{'a}"b'}`)).toBe('a}"b');

  expect(code(() => compileStylesheet(attr('{}')))).toBe(Code.XPathSyntax);
  for (const bad of ['{', '}', '{{{', '}}}']) {
    expect(code(() => compileStylesheet(attr(bad)))).toBe(Code.BadAvt);
  }
});
