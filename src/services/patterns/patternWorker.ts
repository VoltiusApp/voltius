import { findRanges } from "@/utils/keywordPatterns";
import type { PatternReply, PatternRequest } from "./patternRunner";

const scope = self as unknown as { onmessage: (e: { data: PatternRequest }) => void; postMessage: (reply: PatternReply) => void };

scope.onmessage = ({ data }) => scope.postMessage(findRanges(data.sources, data.texts));
scope.postMessage("ready");
