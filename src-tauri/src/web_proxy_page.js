(function (p) {
  // The page is untrusted: it must not reach the native accessor, so replace it where it lives and
  // use only built-ins captured before the page could swap them.
  var d = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  var apply = Reflect.apply, indexOf = String.prototype.indexOf, slice = String.prototype.slice;
  if (d && d.get && d.set) {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: false,
      enumerable: d.enumerable,
      get: function () {
        var all = apply(d.get, this, []), own = '';
        for (var at = 0, end; at < all.length; at = end + 2) {
          end = apply(indexOf, all, ['; ', at]);
          if (end < 0) end = all.length;
          if (apply(slice, all, [at, at + p.length]) === p) {
            own += (own && '; ') + apply(slice, all, [at + p.length, end]);
          }
        }
        return own;
      },
      set: function (v) {
        apply(d.set, this, [p + String(v).replace(/^\s+/, '')
          .replace(/;\s*secure\s*(?=;|$)/ig, '')
          .replace(/;\s*samesite\s*=\s*none/ig, '; SameSite=Lax')]);
      }
    });
  }
  // It would list every proxied host's cookies; without it pages fall back to document.cookie.
  for (var o = window; o; o = Object.getPrototypeOf(o)) delete o.cookieStore;
  var WS = window.WebSocket;
  if (WS) {
    var Wrapped = function WebSocket(url, protocols) {
      try {
        var u = new URL(url, location.href);
        if (u.protocol === 'wss:' && u.host === location.host) {
          u.protocol = 'ws:';
          url = u.href;
        }
      } catch (e) {}
      return protocols === undefined ? new WS(url) : new WS(url, protocols);
    };
    Wrapped.prototype = WS.prototype;
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { Wrapped[k] = WS[k]; });
    window.WebSocket = Wrapped;
  }
})
