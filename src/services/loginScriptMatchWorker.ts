import type { LoginScriptMatchReply, LoginScriptMatchRequest } from "./loginScriptMatch";

const scope = self as unknown as {
  onmessage: (e: { data: LoginScriptMatchRequest }) => void;
  postMessage: (reply: LoginScriptMatchReply) => void;
};

scope.onmessage = ({ data }) => {
  try {
    const match = new RegExp(data.source).exec(data.text);
    scope.postMessage(match ? { index: match.index, length: match[0].length } : null);
  } catch {
    scope.postMessage(null);
  }
};

scope.postMessage("ready");
