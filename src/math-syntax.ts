// Ported from micromark-extension-math 3.1.0 (MIT, Copyright (c) 2020 Titus Wormer), to read formulas
// without KaTeX, which that package depends on for HTML this package never draws.
import { factorySpace } from "micromark-factory-space";
import { markdownLineEnding } from "micromark-util-character";
import type {
  Construct,
  Extension,
  Previous,
  Resolver,
  State,
  Token,
  TokenizeContext,
  Tokenizer,
} from "micromark-util-types";

const dollarSign = 36;
const space = 32;
const tabSize = 4;

const mathFlow: Construct = {
  tokenize: tokenizeMathFenced,
  concrete: true,
  name: "mathFlow",
};

const nonLazyContinuation: Construct = {
  tokenize: tokenizeNonLazyContinuation,
  partial: true,
};

function tokenizeMathFenced(
  this: TokenizeContext,
  effects: Parameters<Tokenizer>[0],
  ok: State,
  nok: State,
): State {
  const self = this;
  const tail = self.events[self.events.length - 1];
  const initialSize =
    tail && tail[1].type === "linePrefix" ? tail[2].sliceSerialize(tail[1], true).length : 0;
  let sizeOpen = 0;

  return start;

  function start(code: number | null) {
    effects.enter("mathFlow" as never);
    effects.enter("mathFlowFence" as never);
    effects.enter("mathFlowFenceSequence" as never);
    return sequenceOpen(code);
  }

  function sequenceOpen(code: number | null): ReturnType<State> {
    if (code === dollarSign) {
      effects.consume(code);
      sizeOpen++;
      return sequenceOpen;
    }
    if (sizeOpen < 2) return nok(code);
    effects.exit("mathFlowFenceSequence" as never);
    return factorySpace(effects, metaBefore, "whitespace")(code);
  }

  function metaBefore(code: number | null): ReturnType<State> {
    if (code === null || markdownLineEnding(code)) return metaAfter(code);
    effects.enter("mathFlowFenceMeta" as never);
    effects.enter("chunkString", { contentType: "string" });
    return meta(code);
  }

  function meta(code: number | null): ReturnType<State> {
    if (code === null || markdownLineEnding(code)) {
      effects.exit("chunkString");
      effects.exit("mathFlowFenceMeta" as never);
      return metaAfter(code);
    }
    if (code === dollarSign) return nok(code);
    effects.consume(code);
    return meta;
  }

  function metaAfter(code: number | null): ReturnType<State> {
    effects.exit("mathFlowFence" as never);
    if (self.interrupt) return ok(code);
    return effects.attempt(nonLazyContinuation, beforeNonLazyContinuation, after)(code);
  }

  function beforeNonLazyContinuation(code: number | null): ReturnType<State> {
    return effects.attempt(
      { tokenize: tokenizeClosingFence, partial: true },
      after,
      contentStart,
    )(code);
  }

  function contentStart(code: number | null): ReturnType<State> {
    return (
      initialSize
        ? factorySpace(effects, beforeContentChunk, "linePrefix", initialSize + 1)
        : beforeContentChunk
    )(code);
  }

  function beforeContentChunk(code: number | null): ReturnType<State> {
    if (code === null) return after(code);
    if (markdownLineEnding(code)) {
      return effects.attempt(nonLazyContinuation, beforeNonLazyContinuation, after)(code);
    }
    effects.enter("mathFlowValue" as never);
    return contentChunk(code);
  }

  function contentChunk(code: number | null): ReturnType<State> {
    if (code === null || markdownLineEnding(code)) {
      effects.exit("mathFlowValue" as never);
      return beforeContentChunk(code);
    }
    effects.consume(code);
    return contentChunk;
  }

  function after(code: number | null): ReturnType<State> {
    effects.exit("mathFlow" as never);
    return ok(code);
  }

  function tokenizeClosingFence(effects: Parameters<Tokenizer>[0], ok: State, nok: State): State {
    let size = 0;

    return factorySpace(
      effects,
      beforeSequenceClose,
      "linePrefix",
      self.parser.constructs.disable.null!.includes("codeIndented") ? undefined : tabSize,
    );

    function beforeSequenceClose(code: number | null) {
      effects.enter("mathFlowFence" as never);
      effects.enter("mathFlowFenceSequence" as never);
      return sequenceClose(code);
    }

    function sequenceClose(code: number | null): ReturnType<State> {
      if (code === dollarSign) {
        size++;
        effects.consume(code);
        return sequenceClose;
      }
      if (size < sizeOpen) return nok(code);
      effects.exit("mathFlowFenceSequence" as never);
      return factorySpace(effects, afterSequenceClose, "whitespace")(code);
    }

    function afterSequenceClose(code: number | null): ReturnType<State> {
      if (code === null || markdownLineEnding(code)) {
        effects.exit("mathFlowFence" as never);
        return ok(code);
      }
      return nok(code);
    }
  }
}

function tokenizeNonLazyContinuation(
  this: TokenizeContext,
  effects: Parameters<Tokenizer>[0],
  ok: State,
  nok: State,
): State {
  const self = this;

  return start;

  function start(code: number | null) {
    if (code === null) return ok(code);
    effects.enter("lineEnding");
    effects.consume(code);
    effects.exit("lineEnding");
    return lineStart;
  }

  function lineStart(code: number | null) {
    return self.parser.lazy[self.now().line] ? nok(code) : ok(code);
  }
}

const mathText: Construct = {
  tokenize: tokenizeMathText,
  resolve: resolveMathText,
  previous,
  name: "mathText",
};

function tokenizeMathText(
  this: TokenizeContext,
  effects: Parameters<Tokenizer>[0],
  ok: State,
  nok: State,
): State {
  let sizeOpen = 0;
  let size: number;
  let token: Token;

  return start;

  function start(code: number | null) {
    effects.enter("mathText" as never);
    effects.enter("mathTextSequence" as never);
    return sequenceOpen(code);
  }

  function sequenceOpen(code: number | null): ReturnType<State> {
    if (code === dollarSign) {
      effects.consume(code);
      sizeOpen++;
      return sequenceOpen;
    }
    effects.exit("mathTextSequence" as never);
    return between(code);
  }

  function between(code: number | null): ReturnType<State> {
    if (code === null) return nok(code);
    if (code === dollarSign) {
      token = effects.enter("mathTextSequence" as never);
      size = 0;
      return sequenceClose(code);
    }
    if (code === space) {
      effects.enter("space" as never);
      effects.consume(code);
      effects.exit("space" as never);
      return between;
    }
    if (markdownLineEnding(code)) {
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      return between;
    }
    effects.enter("mathTextData" as never);
    return data(code);
  }

  function data(code: number | null): ReturnType<State> {
    if (code === null || code === space || code === dollarSign || markdownLineEnding(code)) {
      effects.exit("mathTextData" as never);
      return between(code);
    }
    effects.consume(code);
    return data;
  }

  function sequenceClose(code: number | null): ReturnType<State> {
    if (code === dollarSign) {
      effects.consume(code);
      size++;
      return sequenceClose;
    }
    if (size === sizeOpen) {
      effects.exit("mathTextSequence" as never);
      effects.exit("mathText" as never);
      return ok(code);
    }
    (token as { type: string }).type = "mathTextData";
    return data(code);
  }
}

function resolveMathText(events: Parameters<Resolver>[0]): ReturnType<Resolver> {
  let tailExitIndex = events.length - 4;
  let headEnterIndex = 3;
  let index: number;
  let enter: number | undefined;

  if (
    (events[headEnterIndex]![1].type === "lineEnding" ||
      (events[headEnterIndex]![1].type as string) === "space") &&
    (events[tailExitIndex]![1].type === "lineEnding" ||
      (events[tailExitIndex]![1].type as string) === "space")
  ) {
    index = headEnterIndex;
    while (++index < tailExitIndex) {
      if ((events[index]![1].type as string) === "mathTextData") {
        (events[tailExitIndex]![1] as { type: string }).type = "mathTextPadding";
        (events[headEnterIndex]![1] as { type: string }).type = "mathTextPadding";
        headEnterIndex += 2;
        tailExitIndex -= 2;
        break;
      }
    }
  }

  index = headEnterIndex - 1;
  tailExitIndex++;

  while (++index <= tailExitIndex) {
    if (enter === undefined) {
      if (index !== tailExitIndex && events[index]![1].type !== "lineEnding") enter = index;
    } else if (index === tailExitIndex || events[index]![1].type === "lineEnding") {
      (events[enter]![1] as { type: string }).type = "mathTextData";
      if (index !== enter + 2) {
        events[enter]![1].end = events[index - 1]![1].end;
        events.splice(enter + 2, index - enter - 2);
        tailExitIndex -= index - enter - 2;
        index = enter + 2;
      }
      enter = undefined;
    }
  }

  return events;
}

function previous(this: TokenizeContext, code: number | null): boolean {
  return code !== dollarSign || this.events[this.events.length - 1]![1].type === "characterEscape";
}

export function math(): Extension {
  return {
    flow: { [dollarSign]: mathFlow },
    text: { [dollarSign]: mathText },
  };
}
