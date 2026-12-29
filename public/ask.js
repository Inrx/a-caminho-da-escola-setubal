// The email to the city council. Nothing is sent from this site: the link opens the visitor's own email app.
// Addresses read on 29 December 2026 at https://www.mun-setubal.pt/atividade-municipal/urbanismo/mobilidade-transportes/
export const TO = "dimu@mun-setubal.pt";          // Divisão de Mobilidade Urbana
export const CC = "atendimento@mun-setubal.pt";   // general address of the council
export const LONGEST_LINK = 2000;                 // some email apps cut longer links

export function mailto({ subject, body }) {
  const text = s => encodeURIComponent(s.replace(/\r?\n/g, "\r\n"));
  return `mailto:${TO}?cc=${CC}&subject=${text(subject)}&body=${text(body)}`;
}

/** The first message whose link is short enough. Order them from the longest to the shortest. */
export const shortest = messages => messages.find(m => mailto(m).length <= LONGEST_LINK) ?? messages.at(-1);

/** What the copy button copies: also the addresses and the subject, for people who use webmail. */
export const asText = ({ subject, body }) => `Para: ${TO}\nCc: ${CC}\nAssunto: ${subject}\n\n${body}`;

const list = a => a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} e ${a.at(-1)}`;
const percent = v => v > 0 && v < 0.01 ? "menos de 1%" : `${Math.floor(v * 100)}%`;

/** Asks for the first step of one school's plan. `street` turns a street number into its name. */
export function request(plan, school, street, link) {
  const names = (a, n) => list([...new Set(a.map(s => street(s.street)))].slice(0, n));
  const write = n => {
    const roads = plan.first.streets.filter(s => s.metres && !s.main), spots = plan.first.streets.filter(s => s.crossings);
    const measured = roads.length ? roads : plan.main.streets, helps = plan.first.people > plan.before;
    const asks = [
      measured.length && `Medir a velocidade dos carros durante uma semana: ${names(measured, n)}.`,
      measured.length && (roads.length ? "Testar nessas ruas, com cones e tinta, formas de abrandar os carros." : "Testar nessas ruas, com cones e tinta, vias mais estreitas e ilhas a meio das travessias."),
      spots.length && `Encurtar com cones a travessia de ${names(spots, n)} e tirar o estacionamento junto à passadeira.`,
      "Medir outra vez durante o teste, publicar os resultados e só depois decidir a obra definitiva.",
    ].filter(Boolean);
    return {
      subject: `Ruas mais seguras para ir a pé para a escola: ${school}`,
      body: `Exmos. Senhores,

Peço à Câmara Municipal de Setúbal que torne mais seguras as ruas à volta desta escola, a começar por mudanças pequenas e reversíveis.

Escola: ${school}
Pessoas a 10 minutos ou menos, a pé, com um percurso seguro e direto: ${percent(plan.before / plan.near)} agora${helps ? ` e ${percent(plan.first.people / plan.near)} depois de um primeiro passo` : ""}.

Peço que comecem por:
${asks.map((a, i) => `${i + 1}. ${a}`).join("\n")}

As percentagens são estimativas. As velocidades foram inferidas, não medidas.
Mapa e método: ${link}

Que medidas estão previstas para estas ruas, e quando?

Com os melhores cumprimentos,
[O seu nome]`,
    };
  };
  return shortest([4, 3, 2, 1].map(write));
}

/** Fills a box with the email button, the copy button and the text itself. */
export function askBox(el, message, { title, note }) {
  el.innerHTML = `<h3></h3><p class="note"></p><div class="row"><a class="button main">Pedir estas mudanças por email</a><button type="button">Copiar o texto</button></div><p class="hint" role="status"></p><details><summary>Ver o texto</summary><pre></pre></details>`;
  const at = s => el.querySelector(s), full = asText(message);
  at("h3").textContent = title; at(".note").textContent = note; at("pre").textContent = full; at("a").href = mailto(message);
  at("button").onclick = async () => {
    try { await navigator.clipboard.writeText(full); at(".hint").textContent = "Copiado, com os endereços e o assunto. Cole num email novo e escreva o seu nome no fim."; }
    catch { at(".hint").textContent = "O navegador não permitiu copiar. Abra “Ver o texto” e copie a partir daí."; at("details").open = true; }
  };
}
