// @vitest-environment happy-dom
// DOMPurify (3.5.1) does not sanitize under happy-dom (21): it reads node names through Node.prototype.nodeName, whose happy-dom getter returns "".
// sanitizeHtml itself throws "root node is forbidden and cannot be sanitized in-place" here, so these cover what the module adds around it:
// the afterSanitizeAttributes hook (onAttributes), embedYoutube and htmlToText. What DOMPurify removes (scripts, event handlers, FORBID_TAGS,
// stripMedia) is not covered.
import {describe, expect, test} from "vitest";
import {embedYoutube, htmlToText, onAttributes} from "@/utils/sanitize";

describe("embedYoutube", () => {
    test("turns a YouTube <embed> into an iframe of the same video, dropping the embed's other attributes", () => {
        expect(embedYoutube('<p>a</p><embed type="video/mp4" src="https://www.youtube.com/embed/ID?t=1" width="1" height="1"><p>b</p>'))
            .toBe('<p>a</p><iframe src="https://www.youtube.com/embed/ID?t=1" width="560" height="315" allowfullscreen></iframe><p>b</p>');
        expect(embedYoutube('<embed src="https://www.youtube-nocookie.com/embed/ID">'))
            .toBe('<iframe src="https://www.youtube-nocookie.com/embed/ID" width="560" height="315" allowfullscreen></iframe>');
    });

    test("leaves any other embed, and HTML without one, as it is", () => {
        for (const html of ['<embed src="https://example.com/x.swf">', '<embed src="https://www.youtube.com/watch?v=ID">', "<embed src='https://www.youtube.com/embed/ID'>", "<p>no embed</p>"]) {
            expect(embedYoutube(html)).toBe(html);
        }
    });

    // The src is copied into a new tag's attribute as it is: a quote entity inside it would end that attribute and turn the rest into attributes.
    test.each(["&quot;", "&#34;", "&#0034;", "&#x22;", "&QUOT;"])("leaves an embed whose src holds the quote entity %s alone, so no iframe with injected attributes comes of it", (entity) => {
        const html = `<embed src="https://www.youtube.com/embed/ID?x=${entity} onload=${entity}alert(1)">`;

        expect(embedYoutube(html)).toBe(html);
    });
});

describe("onAttributes", () => {
    /** Parses html and runs the hook on every element, as DOMPurify does. Returns what the hook left. */
    const afterHook = (html: string): string => {
        const root = document.createElement("div");
        root.innerHTML = html;
        for (const node of root.querySelectorAll("*")) onAttributes(node);
        return root.innerHTML;
    };

    /** Browsers' style object lists the declared longhand properties when iterated; happy-dom's cannot be iterated, so the element gets this stand-in, built from its style attribute. */
    const withStyle = (html: string): HTMLElement => {
        const root = document.createElement("div");
        root.innerHTML = html;
        const node = root.firstElementChild as HTMLElement;
        const declarations = new Map(
            (node.getAttribute("style") ?? "").split(";")
                .map((declaration) => declaration.split(":").map((part) => part.trim()) as [string, string])
                .filter(([name]) => name)
        );
        Object.defineProperty(node, "style", {
            configurable: true,
            value: {
                [Symbol.iterator]: (): IterableIterator<string> => declarations.keys(),
                get length(): number {
                    return declarations.size;
                },
                getPropertyValue: (name: string): string => declarations.get(name) ?? "",
                removeProperty: (name: string): void => {
                    declarations.delete(name);
                }
            }
        });
        return node;
    };

    /** The style properties the hook leaves on the html's element. */
    const keptStyle = (html: string): string[] => {
        const node = withStyle(html);
        onAttributes(node);
        return [...node.style];
    };

    test("keeps text formatting from a style (size, font, color, borders, spacing) and drops the rest: position, display, opacity and url()", () => {
        expect(keptStyle('<span style="width: 10px; height: 1em; font-size: 14px; font-weight: bold; color: red; background-color: #fff; text-align: center; border-bottom-style: solid; padding-top: 2px; margin-top: 4px; position: fixed; top: 0; z-index: 9999; display: none; visibility: hidden; opacity: 0; pointer-events: none; max-width: 90%; background-image: url(https://evil.example/x.png); border-image: url(https://evil.example/x.png) 30; margin-left: -8px">t</span>'))
            .toEqual(["width", "height", "font-size", "font-weight", "color", "background-color", "text-align", "border-bottom-style", "padding-top", "margin-top"]);
    });

    test("drops the style attribute once nothing is left, and drops it whole on an element that is neither HTML nor SVG", () => {
        const div = withStyle('<div style="position: fixed; z-index: 1">t</div>');
        onAttributes(div);
        expect(div.hasAttribute("style")).toBe(false);

        const math = document.createElementNS("http://www.w3.org/1998/Math/MathML", "math");
        math.setAttribute("style", "color: red");
        onAttributes(math);
        expect(math.hasAttribute("style")).toBe(false);
    });

    test("drops the height of images, videos and YouTube iframes, and keeps it on other elements", () => {
        expect(keptStyle('<img src="x.png" style="width: 50px; height: 100px">')).toEqual(["width"]);
        expect(keptStyle('<video src="v.mp4" style="width: 50px; height: 100px"></video>')).toEqual(["width"]);
        expect(keptStyle('<iframe src="https://www.youtube.com/embed/ID" style="width: 50px; height: 100px"></iframe>')).toEqual(["width"]);
        expect(keptStyle('<div style="width: 50px; height: 100px">t</div>')).toEqual(["width", "height"]);
        expect(keptStyle('<iframe src="https://example.com/" style="width: 50px; height: 100px"></iframe>')).toEqual(["width", "height"]);
    });

    test("drops a zero width or height of an iframe, and negative margins", () => {
        expect(keptStyle('<iframe src="https://gall.dcinside.com/board/poll" style="width: 0; height: 0px; margin-top: 0"></iframe>')).toEqual(["margin-top"]);
        expect(keptStyle('<div style="margin-top: -4px; margin-left: 4px">t</div>')).toEqual(["margin-left"]);
    });

    test("makes links open in a new tab: target=_blank and rel=noopener noreferrer replace what the link had", () => {
        expect(afterHook('<a href="https://example.com/">x</a><a href="https://example.com/" target="_self" rel="opener">y</a><area href="https://example.com/a">'))
            .toBe('<a href="https://example.com/" target="_blank" rel="noopener noreferrer">x</a><a href="https://example.com/" target="_blank" rel="noopener noreferrer">y</a><area href="https://example.com/a" target="_blank" rel="noopener noreferrer">');
    });

    test("makes SVG links open in a new tab as well", () => {
        expect(afterHook('<svg><a xlink:href="https://example.com/"><text>x</text></a></svg>'))
            .toBe('<svg><a xlink:href="https://example.com/" target="_blank" rel="noopener noreferrer"><text>x</text></a></svg>');
    });

    test("takes the address off links to an anchor of the page instead of making them open in a new tab", () => {
        expect(afterHook('<a href="#comment_1">x</a><a href="#top" target="_blank">y</a><svg><a xlink:href="#top"><text>z</text></a></svg>'))
            .toBe('<a>x</a><a target="_blank">y</a><svg><a><text>z</text></a></svg>');
    });

    test("leaves an <a> without an address alone", () => {
        expect(afterHook('<a id="top">w</a>')).toBe('<a id="top">w</a>');
    });

    test("makes an ordinary video play on click (controls, no autoplay) and lets gifs and dccon videos loop on their own", () => {
        expect(afterHook('<video src="v.mp4" autoplay></video><video class="written_dccon" src="g.mp4"></video><video data-src="g.mp4"></video><video src="https://dcimg5.dcinside.com/dccon.php?no=1"></video>'))
            .toBe('<video src="v.mp4" controls=""></video><video class="written_dccon" src="g.mp4" autoplay="" loop="" muted="" playsinline=""></video><video data-src="g.mp4" autoplay="" loop="" muted="" playsinline=""></video><video src="https://dcimg5.dcinside.com/dccon.php?no=1" autoplay="" loop="" muted="" playsinline=""></video>');
    });

    test("makes images and iframes load lazily, and leaves an iframe only the permissions videos need", () => {
        expect(afterHook('<img src="x.png"><iframe src="https://www.youtube.com/embed/ID" allow="autoplay; camera; microphone; encrypted-media; fullscreen"></iframe><iframe src="https://example.com/" allow="camera"></iframe>'))
            .toBe('<img src="x.png" loading="lazy"><iframe src="https://www.youtube.com/embed/ID" allow="autoplay; encrypted-media; fullscreen" loading="lazy"></iframe><iframe src="https://example.com/" loading="lazy"></iframe>');
    });
});

describe("htmlToText", () => {
    test("replaces each tag with a space and decodes the entities of serialized text, so 'R&B' is there for a block word to match", () => {
        expect(htmlToText("<b>R&amp;B</b> &lt;3&gt;&nbsp;!")).toBe(" R&B  <3> !");
    });

    test("decodes &amp; last, so '&amp;lt;' does not open up twice", () => {
        expect(htmlToText("&amp;lt;b&amp;gt;")).toBe("&lt;b&gt;");
    });

    test("skips attributes and comments whole, so a '>' in an attribute value or markup in a comment is not text", () => {
        expect(htmlToText('<span title="a>b">t</span>')).toBe(" t ");
        expect(htmlToText("a<!-- <b>x</b> -->b")).toBe("a b");
    });

    test("leaves plain text as it is", () => {
        expect(htmlToText("R&B <3")).toBe("R&B <3");
    });
});
