// Tokenizers for Obsidian syntax that the markdown parser must not look inside:
// [[wikilinks]], ![[embeds]] and $inline maths$ with Obsidian's rules.
import { markdownLineEnding, markdownLineEndingOrSpace } from "micromark-util-character";
import { codes } from "micromark-util-symbol";
import type {
  Code,
  Construct,
  Effects,
  Extension,
  State,
  TokenizeContext,
} from "micromark-util-types";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    wikiLink: "wikiLink";
    wikiLinkMarker: "wikiLinkMarker";
    wikiLinkValue: "wikiLinkValue";
    obsidianMath: "obsidianMath";
    obsidianMathMarker: "obsidianMathMarker";
    obsidianMathData: "obsidianMathData";
  }
}

const isDigit = (code: Code) => code !== null && code >= codes.digit0 && code <= codes.digit9;

function tokenizeWikiLink(embed: boolean) {
  return function tokenize(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
    let size = 0;
    const start: State = (code) => {
      effects.enter("wikiLink");
      effects.enter("wikiLinkMarker");
      if (embed) {
        if (code !== codes.exclamationMark) return nok(code);
        effects.consume(code);
        return open1;
      }
      return open1(code);
    };
    const open1: State = (code) => {
      if (code !== codes.leftSquareBracket) return nok(code);
      effects.consume(code);
      return open2;
    };
    const open2: State = (code) => {
      if (code !== codes.leftSquareBracket) return nok(code);
      effects.consume(code);
      effects.exit("wikiLinkMarker");
      effects.enter("wikiLinkValue");
      return inside;
    };
    const inside: State = (code) => {
      if (code === codes.eof || markdownLineEnding(code) || code === codes.leftSquareBracket)
        return nok(code);
      if (code === codes.rightSquareBracket) {
        if (size === 0) return nok(code);
        effects.exit("wikiLinkValue");
        effects.enter("wikiLinkMarker");
        effects.consume(code);
        return close;
      }
      size++;
      effects.consume(code);
      return inside;
    };
    const close: State = (code) => {
      if (code !== codes.rightSquareBracket) return nok(code);
      effects.consume(code);
      effects.exit("wikiLinkMarker");
      effects.exit("wikiLink");
      return ok;
    };
    return start;
  };
}

/**
 * Inline maths as Obsidian reads it: the opening `$` is not followed by a space, the closing `$` is
 * not preceded by one and not followed by a digit. So "$400 and $120" stays text.
 */
function tokenizeMath(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  let last: Code = null;
  const start: State = (code) => {
    effects.enter("obsidianMath");
    effects.enter("obsidianMathMarker");
    effects.consume(code);
    effects.exit("obsidianMathMarker");
    return first;
  };
  const first: State = (code) => {
    if (code === codes.eof || code === codes.dollarSign || markdownLineEndingOrSpace(code))
      return nok(code);
    effects.enter("obsidianMathData");
    return data(code);
  };
  const data: State = (code) => {
    if (code === codes.eof) return nok(code);
    if (code === codes.dollarSign && !markdownLineEndingOrSpace(last)) {
      effects.exit("obsidianMathData");
      effects.enter("obsidianMathMarker");
      effects.consume(code);
      effects.exit("obsidianMathMarker");
      return after;
    }
    if (markdownLineEnding(code)) {
      effects.exit("obsidianMathData");
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      last = code;
      effects.enter("obsidianMathData");
      return data;
    }
    if (code === codes.backslash) {
      // A backslash keeps the next character as maths, so \$ does not close.
      last = code;
      effects.consume(code);
      return escaped;
    }
    last = code;
    effects.consume(code);
    return data;
  };
  const escaped: State = (code) => {
    if (code === codes.eof || markdownLineEnding(code)) return data(code);
    last = code;
    effects.consume(code);
    return data;
  };
  const after: State = (code) => {
    if (isDigit(code)) return nok(code);
    effects.exit("obsidianMath");
    return ok(code);
  };
  return start;
}

function notAfterDollar(this: TokenizeContext, code: Code): boolean {
  return code !== codes.dollarSign && code !== codes.backslash;
}

const wikiLink: Construct = { name: "wikiLink", tokenize: tokenizeWikiLink(false), add: "before" };
const embed: Construct = { name: "wikiEmbed", tokenize: tokenizeWikiLink(true), add: "before" };
const math: Construct = {
  name: "obsidianMath",
  tokenize: tokenizeMath,
  previous: notAfterDollar,
  add: "before",
};

export function obsidianSyntax(): Extension {
  return {
    text: {
      [codes.leftSquareBracket]: wikiLink,
      [codes.exclamationMark]: embed,
      [codes.dollarSign]: math,
    },
  };
}
