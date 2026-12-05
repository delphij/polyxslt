// An XSLTProcessor with the interface browsers provide, for browsers that no longer do.
import { XHTML_NS } from '../out/finish.js';
import { isBlank } from '../xpath/value.js';
import { compileStylesheet } from '../xslt/compile.js';
import type { Stylesheet } from '../xslt/runtime.js';
import { type Result, run } from '../xslt/transform.js';

const key = (ns: string | null, name: string) => `${ns ?? ''} ${name}`;

export class XSLTProcessor {
  #sheet: Stylesheet | undefined;
  #params = new Map<string, unknown>();

  importStylesheet(style: Node): void {
    let doc = style as Document;
    if (style.nodeType !== 9) {
      doc = document.implementation.createDocument(null, null);
      doc.appendChild(doc.importNode(style, true));
    }
    this.#sheet = compileStylesheet(doc);
  }

  #run(source: Node, output: Document): Result {
    if (!this.#sheet) throw new Error('no stylesheet imported');
    return run(this.#sheet, source, output);
  }

  /** Returns null on failure, as Chromium does; the error is logged. */
  transformToFragment(source: Node, output: Document): DocumentFragment | null {
    try {
      return this.#run(source, output).fragment;
    } catch (e) {
      console.error(e);
      return null;
    }
  }

  transformToDocument(source: Node): Document | null {
    try {
      const html = document.implementation.createHTMLDocument('');
      const { fragment, method } = this.#run(source, html);
      if (method === 'xml') {
        const xml = document.implementation.createDocument(null, null);
        for (const n of fragment.childNodes) {
          if (n.nodeType !== 3 || !isBlank(n.nodeValue ?? '')) {
            xml.appendChild(xml.importNode(n, true));
          }
        }
        return xml;
      }
      if (method === 'text') {
        const pre = html.createElementNS(XHTML_NS, 'pre');
        pre.append(fragment);
        html.body.append(pre);
      } else {
        const first = fragment.firstElementChild;
        if (first && first.namespaceURI === XHTML_NS && first.localName === 'html') {
          html.replaceChild(first, html.documentElement);
        } else {
          html.body.append(fragment);
        }
      }
      return html;
    } catch (e) {
      console.error(e);
      return null;
    }
  }

  // xsl:param is not supported in 1.0; parameters are kept for the interface only.
  setParameter(ns: string | null, name: string, value: unknown): void {
    this.#params.set(key(ns, name), value);
  }

  getParameter(ns: string | null, name: string): unknown {
    return this.#params.get(key(ns, name)) ?? null;
  }

  removeParameter(ns: string | null, name: string): void {
    this.#params.delete(key(ns, name));
  }

  clearParameters(): void {
    this.#params.clear();
  }

  reset(): void {
    this.#sheet = undefined;
    this.#params.clear();
  }
}

/** Installs XSLTProcessor as a global if the browser has none. */
export function install(): void {
  const g = globalThis as { XSLTProcessor?: unknown };
  g.XSLTProcessor ??= XSLTProcessor;
}
