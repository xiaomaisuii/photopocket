(() => {
  const { completeCarousels, CAROUSEL_QUERY, CAROUSEL_RESULT, MAX_RESPONSE_SIZE } = PhotoPocketMediaSources;
  const recent = new Map();
  const watched = new WeakSet();

  function isPostData(value) {
    try {
      const url = new URL(value, location.href);
      return url.origin === location.origin && (
        /^\/(?:api\/graphql|graphql\/query)\/?$/.test(url.pathname)
        || /^\/api\/v1\/media\/[^/]+\/(?:info|web_info)\/?$/.test(url.pathname)
      );
    } catch {
      return false;
    }
  }

  function record(text) {
    for (const post of completeCarousels(text)) {
      recent.delete(post.code);
      recent.set(post.code, JSON.stringify(post));
      if (recent.size > 24) recent.delete(recent.keys().next().value);
    }
  }

  document.addEventListener(CAROUSEL_QUERY, ({ detail: code }) => {
    const detail = recent.get(code);
    if (detail) document.dispatchEvent(new CustomEvent(CAROUSEL_RESULT, { detail }));
  });

  // Observe responses Instagram already requested in this page. Its requests and
  // responses continue through the native browser APIs unchanged.
  window.fetch = new Proxy(window.fetch, {
    apply(target, receiver, args) {
      const request = Reflect.apply(target, receiver, args);
      void request.then((response) => {
        if (response.ok && isPostData(response.url)
            && !(Number(response.headers.get("content-length")) > MAX_RESPONSE_SIZE)) {
          return response.clone().text().then(record);
        }
      }).catch(() => {});
      return request;
    }
  });

  XMLHttpRequest.prototype.open = new Proxy(XMLHttpRequest.prototype.open, {
    apply(target, xhr, args) {
      const result = Reflect.apply(target, xhr, args);
      if (!watched.has(xhr) && isPostData(args[1])) {
        watched.add(xhr);
        xhr.addEventListener("load", () => {
          if (xhr.status !== 200 || !isPostData(xhr.responseURL)) return;
          if (xhr.responseType === "json") record(JSON.stringify(xhr.response));
          else if (!xhr.responseType || xhr.responseType === "text") record(xhr.responseText);
        });
      }
      return result;
    }
  });
})();
