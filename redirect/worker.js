const SITE = "https://a-caminho-da-escola-setubal.ines-garcia.workers.dev";

export default {
  fetch(request) {
    const { pathname, search } = new URL(request.url);
    return Response.redirect(SITE + pathname + search, 301);
  },
};
