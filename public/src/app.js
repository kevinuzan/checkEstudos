// --- SEGURANÇA: escapar texto vindo de fora antes de inserir no HTML ---
// Matéria/tópico/subtópico do Edital podem vir de um PDF processado por IA
// (sugestão de edital via PDF) — ou seja, o TEXTO É EFETIVAMENTE
// CONTROLÁVEL por quem monta o PDF. Sem escapar, um PDF malicioso poderia
// instruir a IA a devolver um "tópico" contendo HTML/JS (ex: uma tag
// <img onerror=...>), que rodaria no navegador de quem importou o edital
// quando a lista fosse exibida. Usar sempre que um desses textos for
// inserido via innerHTML/template string.
function escaparHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Pra texto que vai DENTRO de um onclick="...('${x}')": escapa primeiro pro
// contexto de string JS (aspas simples/barra invertida) e depois pro
// contexto de atributo HTML (protege contra a própria string quebrar o
// atributo com uma aspas dupla, escapando pra fora do onclick).
function escaparParaOnclick(str) {
    const paraJs = String(str ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return escaparHtml(paraJs);
}

// Estado para manter matérias minimizadas
let estadosMinimizados = JSON.parse(localStorage.getItem('editais_minimizados')) || {};

// Lista de planos (metas de estudo, ex: TRT, ENAM) carregada do servidor
let planosDisponiveis = [];
// Plano atualmente selecionado (aba ativa)
let planoAtual = localStorage.getItem('edital_plano_atual') || null;
// Itens do plano atual (cache usado para abrir os modais de edição)
let itensAtuais = [];
// Id do tópico em edição no modal
let idEmEdicao = null;

// Seleção em massa de tópicos no Edital (para migrar vários de uma vez para outro plano)
let modoSelecaoEdital = false;
let itensSelecionadosEdital = new Set();

// Tópicos com subtópicos expandidos no Edital (não persiste — some ao recarregar a página)
let topicosExpandidosEdital = new Set();

// View ativa: "resumo", "edital", "estudos", "flashcards", "questoes"...
let viewAtual = 'resumo';

// Esconde/mostra o menu lateral (desktop) para a página ganhar largura. A escolha fica guardada
// no aparelho; o index.html aplica a classe antes de desenhar para não "piscar".
function alternarSidebar() {
    const oculta = document.documentElement.classList.toggle('sidebar-oculta');
    try { localStorage.setItem('checkestudos_sidebar_oculta', oculta ? '1' : '0'); } catch (err) { /* sem storage: vale só até recarregar */ }
}

// Jogo escolhido na tela de seleção, aguardando a resposta do modal
// "iniciar o cronômetro?" antes de efetivamente abrir o iframe.
let jogoTipoPendente = null;

// Filtro de jogos por plano ("geral" ou o nome de um plano específico),
// mostrado no cabeçalho da aba Jogo. Persiste entre sessões.
let jogoFiltroPlano = localStorage.getItem('jogo_filtro_plano') || 'geral';

// Filtro de baralhos por matéria ("geral" ou o nome de uma matéria específica),
// mostrado no cabeçalho da aba Flashcards. Persiste entre sessões.
let flashcardsFiltroMateria = localStorage.getItem('flashcards_filtro_materia') || 'geral';

// ==================================================================
// ASSISTENTE DE IA (botão flutuante)
// A IA só PROPÕE alterações. O app mostra a lista exata (montada pelo servidor) e só
// executa depois do "Confirmar". Cada alteração aplicada tem um botão "Desfazer".
// ==================================================================
let assistenteHistorico = [];   // [{role, content}] só texto, reenviado a cada mensagem
let assistenteOcupado = false;

function assistenteAlternar() {
    const painel = document.getElementById('assistente-painel');
    const abrir = painel.style.display === 'none';
    painel.style.display = abrir ? 'flex' : 'none';
    if (abrir) {
        const msgs = document.getElementById('assistente-msgs');
        if (!msgs.children.length) {
            assistenteAdicionar('ia', 'Oi! Posso responder sobre os seus editais, sessões e baralhos, e também propor alterações (sempre pedindo a sua confirmação antes de mudar qualquer coisa — e dá para desfazer).\n\nExemplos:\n• Quais matérias são comuns entre os meus editais?\n• Corrija a sessão de hoje: foram 20 questões, 2 acertos\n• Renomeie o baralho "X" para "Y"');
        }
        document.getElementById('assistente-texto').focus();
    }
}

function assistenteAdicionar(papel, texto) {
    const msgs = document.getElementById('assistente-msgs');
    const div = document.createElement('div');
    div.className = `assistente-msg assistente-msg-${papel === 'user' ? 'user' : 'ia'}`;
    div.textContent = texto;    // textContent: nunca interpreta HTML do texto da IA
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    return div;
}

async function assistenteEnviar() {
    if (assistenteOcupado) return;
    const campo = document.getElementById('assistente-texto');
    const texto = campo.value.trim();
    if (!texto) return;
    campo.value = '';
    assistenteAdicionar('user', texto);
    const aguarde = assistenteAdicionar('ia', 'Pensando...');
    assistenteOcupado = true;
    document.getElementById('assistente-enviar').disabled = true;
    try {
        const res = await fetch('/api/assistente/mensagem', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mensagem: texto, historico: assistenteHistorico })
        });
        const d = await res.json().catch(() => ({}));
        aguarde.remove();
        if (!res.ok || !d.success) {
            assistenteAdicionar('ia', d.error || 'Não foi possível falar com o assistente agora.');
        } else {
            assistenteAdicionar('ia', d.texto);
            assistenteHistorico.push({ role: 'user', content: texto }, { role: 'assistant', content: d.texto });
            assistenteHistorico = assistenteHistorico.slice(-10);
            if (d.proposta) assistenteMostrarProposta(d.proposta);
        }
    } catch (err) {
        aguarde.remove();
        assistenteAdicionar('ia', 'Sem conexão com o assistente. Tente de novo.');
    } finally {
        assistenteOcupado = false;
        document.getElementById('assistente-enviar').disabled = false;
    }
}

// Cartão de confirmação: lista TODAS as alterações (texto vindo do servidor, escapado aqui).
function assistenteMostrarProposta(proposta) {
    const msgs = document.getElementById('assistente-msgs');
    const div = document.createElement('div');
    div.className = 'assistente-proposta';
    div.innerHTML = `
        <strong>⚠️ Confirme as alterações:</strong>
        <ul>${proposta.descricoes.map(d => `<li>${escaparHtml(d)}</li>`).join('')}</ul>
        ${proposta.ignoradas && proposta.ignoradas.length ? `<p class="config-texto-ajuda">Não incluí: ${escaparHtml(proposta.ignoradas.join(' '))}</p>` : ''}
        <div class="assistente-proposta-acoes">
            <button type="button" data-id="${escaparHtml(proposta.id)}" onclick="assistenteConfirmar(this)">✅ Confirmar</button>
            <button type="button" class="btn-secundario" data-id="${escaparHtml(proposta.id)}" onclick="assistenteCancelar(this)">Cancelar</button>
        </div>`;
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
}

async function assistenteConfirmar(btn) {
    const cartao = btn.closest('.assistente-proposta');
    cartao.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try {
        const res = await fetch('/api/assistente/confirmar', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ propostaId: btn.dataset.id })
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok || !d.success) {
            cartao.querySelector('.assistente-proposta-acoes').innerHTML = `<span>${escaparHtml(d.error || 'Não foi possível aplicar.')}</span>`;
            return;
        }
        const falhas = d.falhas && d.falhas.length ? `<p class="config-texto-ajuda">Não aplicado: ${escaparHtml(d.falhas.join(' '))}</p>` : '';
        cartao.querySelector('.assistente-proposta-acoes').innerHTML = `
            <span>✅ Feito (${d.aplicadas.length} alteração(ões)).</span>
            ${d.historicoId ? `<button type="button" class="btn-secundario" data-id="${escaparHtml(d.historicoId)}" onclick="assistenteDesfazer(this)">↩️ Desfazer</button>` : ''}${falhas}`;
        assistenteAtualizarTelas();
    } catch (err) {
        cartao.querySelector('.assistente-proposta-acoes').innerHTML = '<span>Sem conexão. Nada foi confirmado — tente de novo.</span>';
    }
}

async function assistenteCancelar(btn) {
    const cartao = btn.closest('.assistente-proposta');
    cartao.querySelector('.assistente-proposta-acoes').innerHTML = '<span>Cancelado. Nada foi alterado.</span>';
    try {
        await fetch('/api/assistente/cancelar', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ propostaId: btn.dataset.id })
        });
    } catch (err) { /* a proposta expira sozinha em 30 min */ }
}

// Desfazer ("Ctrl+Z"): se algo mudou depois, pergunta antes de sobrescrever.
async function assistenteDesfazer(btn, forcar) {
    btn.disabled = true;
    try {
        const res = await fetch('/api/assistente/desfazer', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: btn.dataset.id, forcar: forcar === true })
        });
        const d = await res.json().catch(() => ({}));
        if (res.status === 409 && d.conflito) {
            if (confirm(`${d.error}\n\nDesfazer mesmo assim?`)) return assistenteDesfazer(btn, true);
            btn.disabled = false;
            return;
        }
        if (!res.ok || !d.success) { alert(d.error || 'Não foi possível desfazer.'); btn.disabled = false; return; }
        btn.outerHTML = '<span>↩️ Desfeito.</span>';
        assistenteAtualizarTelas();
    } catch (err) {
        alert('Sem conexão. Nada foi desfeito.');
        btn.disabled = false;
    }
}

async function assistenteMostrarHistorico() {
    const msgs = document.getElementById('assistente-msgs');
    try {
        const res = await fetch('/api/assistente/historico');
        const d = await res.json();
        const div = document.createElement('div');
        div.className = 'assistente-proposta';
        const itens = (d.itens || []);
        div.innerHTML = `<strong>↩️ Alterações recentes (30 dias)</strong>` + (itens.length ? `<ul>${itens.map(h => `
            <li>${escaparHtml(new Date(h.em).toLocaleString('pt-BR'))}: ${escaparHtml(h.descricoes.slice(0, 3).join(' · '))}${h.descricoes.length > 3 ? ` (+${h.descricoes.length - 3})` : ''}
            ${h.desfeito ? ' — <em>desfeito</em>' : ` <button type="button" class="btn-secundario" data-id="${escaparHtml(h.id)}" onclick="assistenteDesfazer(this)">↩️ Desfazer</button>`}</li>`).join('')}</ul>` : '<p class="config-texto-ajuda">Nenhuma alteração feita pelo assistente ainda.</p>');
        msgs.appendChild(div);
        msgs.scrollTop = msgs.scrollHeight;
    } catch (err) { assistenteAdicionar('ia', 'Não consegui carregar o histórico agora.'); }
}

// Depois de aplicar/desfazer, recarrega a tela aberta para refletir os dados novos.
async function assistenteAtualizarTelas() {
    try {
        await atualizarStreak();
        await carregarBaralhosCacheSeExistir();
        await trocarView(viewAtual);
        if (typeof atualizarBadgeGeral === 'function') { await geralCarregarTudo(); atualizarBadgeGeral(); }
    } catch (err) { console.error('Atualizar telas após o assistente:', err); }
}
async function carregarBaralhosCacheSeExistir() {
    try { if (typeof carregarFlashcards === 'function' && viewAtual === 'flashcards') await carregarFlashcards(); } catch (err) { /* ok */ }
}

// Enter envia (Shift+Enter quebra linha) no campo do assistente.
document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && e.target && e.target.id === 'assistente-texto') {
        e.preventDefault();
        assistenteEnviar();
    }
});

// Tópicos removidos do edital não podem continuar nas sessões (aparecem como "removido do edital"
// no Tempo por matéria). O servidor limpa; aqui só pedimos 1x por dia, com falha silenciosa.
async function limparRemovidosDoEditalSeNecessario() {
    try {
        const hoje = new Date().toISOString().slice(0, 10);
        if (localStorage.getItem('limpeza_removidos_dia') === hoje) return;
        const res = await fetch('/api/edital/limpar-removidos', { method: 'POST' });
        const d = await res.json();
        if (d && d.success) localStorage.setItem('limpeza_removidos_dia', hoje);
    } catch (err) { console.error('Limpeza de removidos do edital:', err); }
}

async function iniciar() {
    renderizarSeletorTema();
    renderizarSeletorFundo();
    atualizarRotuloFonteEscala();
    renderizarPaletasCores();
    configurarSeletorCorMateria();
    await carregarPlanos();
    await carregarEdital();
    await carregarTiposEstudo();
    restaurarCronometro();
    await limparRemovidosDoEditalSeNecessario();
    await carregarResumo(); // a view inicial é o Resumo
}

// ==================================================================
// LOGIN (Google) — cada usuário só vê os dados da própria conta, e o
// progresso de estudo passa a ficar salvo no perfil, não no aparelho.
// ==================================================================

let appJaIniciado = false;

// Intercepta toda chamada fetch da página: se o servidor responder 401
// (sessão ausente/expirada), mostra a tela de login em vez de deixar a
// função que chamou quebrar silenciosamente.
const fetchOriginal = window.fetch;
window.fetch = async function (...args) {
    const resposta = await fetchOriginal(...args);
    if (resposta.status === 401) {
        mostrarTelaLogin();
    }
    // 402 = conta em modo somente leitura (sem assinatura ativa): em vez de
    // falhar em silêncio, abre a tela de assinatura.
    if (resposta.status === 402) {
        carregarAssinatura(true);
    }
    // 403 ACESSO_RESTRITO = e-mail fora da lista de liberados (testes fechados).
    if (resposta.status === 403) {
        resposta.clone().json().then(d => {
            if (d && d.codigo === 'ACESSO_RESTRITO') mostrarAcessoRestrito(d.error);
        }).catch(() => { /* corpo não era JSON: ignora */ });
    }
    return resposta;
};

// Mostra o aviso na tela de login e encerra a sessão (o cookie some), pra a
// pessoa poder tentar com outra conta Google.
let avisandoAcessoRestrito = false;
async function mostrarAcessoRestrito(mensagem) {
    if (avisandoAcessoRestrito) return;
    avisandoAcessoRestrito = true;
    try { await fetchOriginal('/api/auth/logout', { method: 'POST' }); } catch (e) { /* sem rede: só mostra o aviso */ }
    appJaIniciado = false;
    await mostrarTelaLogin();
    const erroEl = document.getElementById('login-erro');
    if (erroEl) {
        erroEl.textContent = mensagem || 'O app está em testes fechados.';
        erroEl.style.display = 'block';
    }
    avisandoAcessoRestrito = false;
}

async function iniciarApp() {
    try {
        const res = await fetchOriginal('/api/auth/me');
        if (res.ok) {
            const dados = await res.json();
            mostrarUsuarioLogado(dados.usuario);
            sincronizarTemaComConta(dados.usuario && dados.usuario.tema);
            esconderTelaLogin();
            if (!appJaIniciado) {
                appJaIniciado = true;
                // Uma "abertura" por sessão do navegador (recarregar a página não conta de novo).
                try {
                    if (!sessionStorage.getItem('uso-aberto')) { sessionStorage.setItem('uso-aberto', '1'); registrarUso(null, true); }
                } catch (err) { registrarUso(null, true); }
                await iniciar();
                await carregarAssinatura(true);
                tratarRetornoDaStripe();
            }
            return;
        }
    } catch (err) {
        console.error('Erro ao verificar login:', err);
    }
    mostrarTelaLogin();
}

function mostrarUsuarioLogado(usuario) {
    const bloco = document.getElementById('sidebar-usuario');
    const nomeEl = document.getElementById('usuario-nome');
    const fotoEl = document.getElementById('usuario-foto');
    if (!bloco || !usuario) return;
    bloco.style.display = 'flex';
    if (nomeEl) nomeEl.textContent = usuario.nome || usuario.email || '';
    const tabAdmin = document.getElementById('tab-admin');
    if (tabAdmin) tabAdmin.style.display = usuario.admin ? '' : 'none';
    atualizarBadgeAdmin(usuario.sugestoesNovas || 0);
    if (fotoEl) {
        if (usuario.foto) { fotoEl.src = usuario.foto; fotoEl.style.display = 'block'; }
        else fotoEl.style.display = 'none';
    }
}

let googleSignInIniciado = false;
let tentativasEsperaGoogle = 0;

// O script do Google (accounts.google.com/gsi/client, no <head>) carrega de
// forma assíncrona — na primeira visita, essa função pode rodar antes dele
// terminar de carregar. Antes, isso fazia a função desistir de vez e o botão
// de login só aparecia depois de atualizar a página (quando o script já
// estava em cache). Agora, se o Google ainda não estiver pronto, tenta de
// novo a cada 200ms por até ~10s, em vez de desistir na primeira tentativa.
async function mostrarTelaLogin() {
    const overlay = document.getElementById('login-overlay');
    if (overlay) overlay.style.display = 'flex';
    // Sem sessão não há cronômetro: esconde a bolha flutuante (que fica
    // acima da tela de login) pra ela não aparecer sobre o login.
    document.body.classList.add('sem-sessao');

    if (googleSignInIniciado) return;

    if (typeof google === 'undefined' || !google.accounts) {
        if (tentativasEsperaGoogle < 50) {
            tentativasEsperaGoogle++;
            setTimeout(mostrarTelaLogin, 200);
        } else {
            const erroEl = document.getElementById('login-erro');
            if (erroEl) {
                erroEl.textContent = 'Não foi possível carregar o login do Google. Verifique sua conexão e atualize a página.';
                erroEl.style.display = 'block';
            }
        }
        return;
    }
    try {
        const res = await fetchOriginal('/api/auth/config');
        const config = await res.json();
        if (!config.googleClientId) {
            const erroEl = document.getElementById('login-erro');
            if (erroEl) {
                erroEl.textContent = 'Login com Google ainda não foi configurado neste servidor.';
                erroEl.style.display = 'block';
            }
            return;
        }
        google.accounts.id.initialize({
            client_id: config.googleClientId,
            callback: aoReceberCredencialGoogle
        });
        google.accounts.id.renderButton(
            document.getElementById('google-signin-btn'),
            { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' }
        );
        googleSignInIniciado = true;
    } catch (err) {
        console.error('Erro ao preparar login do Google:', err);
    }
}

function esconderTelaLogin() {
    const overlay = document.getElementById('login-overlay');
    if (overlay) overlay.style.display = 'none';
    document.body.classList.remove('sem-sessao');
}

async function aoReceberCredencialGoogle(resposta) {
    const erroEl = document.getElementById('login-erro');
    try {
        const res = await fetchOriginal('/api/auth/google', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ credential: resposta.credential })
        });
        const dados = await res.json();
        if (res.status === 403 && dados.codigo === 'ACESSO_RESTRITO') {
            if (erroEl) { erroEl.textContent = dados.error; erroEl.style.display = 'block'; }
            return;
        }
        if (!dados.success) throw new Error(dados.error || 'Falha no login');
        if (erroEl) erroEl.style.display = 'none';
        await iniciarApp();
    } catch (err) {
        console.error('Erro ao entrar com Google:', err);
        if (erroEl) {
            erroEl.textContent = 'Não foi possível entrar. Tente novamente.';
            erroEl.style.display = 'block';
        }
    }
}


// ==================================================================
// ASSINATURA (Stripe) — status, paywall, portal e encerramento de conta.
// O servidor é quem decide o acesso; aqui só mostramos o estado e
// levamos a pessoa pro checkout/portal hospedados pela Stripe.
// ==================================================================

let statusAssinatura = null;

function formatarDataAssinatura(valor) {
    if (!valor) return '';
    return new Date(valor).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

async function carregarAssinatura(mostrarPaywallSeSemAcesso) {
    try {
        const res = await fetchOriginal('/api/assinatura/status');
        if (!res.ok) return;
        const dados = await res.json();
        if (!dados.success) return;
        statusAssinatura = dados;
        renderizarAssinatura();
        if (mostrarPaywallSeSemAcesso && dados.cobrancaAtiva && !dados.acesso) abrirPaywall();
    } catch (err) {
        console.error('Erro ao carregar assinatura:', err);
    }
}

function textoStatusAssinatura(s) {
    const preco = s.precoTexto ? ` (${s.precoTexto})` : '';
    if (s.motivo === 'cortesia') return 'Seu acesso está liberado, sem cobrança.';
    if (s.status === 'trialing') {
        if (s.cancelaNoFim) return `Teste grátis até ${formatarDataAssinatura(s.fimDoTrial)}. Você cancelou, então não haverá cobrança.`;
        return `Teste grátis até ${formatarDataAssinatura(s.fimDoTrial)}. Depois disso, a cobrança mensal começa automaticamente${preco}. Cancele quando quiser.`;
    }
    if (s.status === 'active') {
        if (s.cancelaNoFim) return `Assinatura cancelada. Você continua com acesso até ${formatarDataAssinatura(s.fimDoPeriodo)}.`;
        return `Assinatura ativa${preco}. Próxima cobrança em ${formatarDataAssinatura(s.fimDoPeriodo)}.`;
    }
    if (s.status === 'past_due') return 'Não conseguimos cobrar seu cartão. Atualize a forma de pagamento em “Gerenciar assinatura” para não perder o acesso.';
    if (!s.acesso) return 'Sua conta está em modo somente leitura: você vê tudo o que já estudou, mas precisa assinar para registrar novos estudos.';
    return '';
}

function renderizarAssinatura() {
    const s = statusAssinatura;
    if (!s) return;
    const bloco = document.getElementById('config-bloco-assinatura');
    const faixa = document.getElementById('faixa-assinatura');
    if (bloco) bloco.style.display = s.cobrancaAtiva ? '' : 'none';
    if (!s.cobrancaAtiva) { if (faixa) faixa.style.display = 'none'; return; }

    const txt = document.getElementById('assinatura-status-texto');
    if (txt) txt.textContent = textoStatusAssinatura(s);
    const btnAssinar = document.getElementById('btn-config-assinar');
    const btnGerenciar = document.getElementById('btn-config-gerenciar');
    const ajuda = document.getElementById('assinatura-ajuda-gerenciar');
    const podeAssinar = s.motivo !== 'cortesia' && !s.temAssinatura;
    if (btnAssinar) {
        btnAssinar.style.display = podeAssinar ? '' : 'none';
        btnAssinar.textContent = s.jaTeveTrial ? 'Assinar' : `Começar teste grátis de ${s.diasTrial} dias`;
    }
    if (btnGerenciar) btnGerenciar.style.display = s.temCliente && s.motivo !== 'cortesia' ? '' : 'none';
    if (ajuda) ajuda.style.display = s.temCliente && s.motivo !== 'cortesia' ? '' : 'none';

    if (faixa) {
        if (!s.acesso) {
            faixa.innerHTML = '';
            const span = document.createElement('span');
            span.textContent = 'Modo somente leitura — assine para voltar a registrar seus estudos.';
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'btn-assinar btn-assinar-pequeno'; b.textContent = 'Assinar';
            b.addEventListener('click', abrirPaywall);
            faixa.append(span, b);
            faixa.style.display = 'flex';
        } else if (s.status === 'past_due') {
            faixa.textContent = 'Não conseguimos cobrar seu cartão. Atualize a forma de pagamento em Config. › Minha assinatura.';
            faixa.style.display = 'flex';
        } else {
            faixa.style.display = 'none';
        }
    }
}

function abrirPaywall() {
    const s = statusAssinatura || {};
    const overlay = document.getElementById('assinatura-overlay');
    if (!overlay) return;
    const jaTeve = !!s.jaTeveTrial;
    const preco = s.precoTexto || '';
    document.getElementById('paywall-titulo').textContent = jaTeve ? 'Assine o Direto à Posse' : `Teste grátis por ${s.diasTrial || 7} dias`;
    document.getElementById('paywall-sub').textContent = 'Registre estudos, use flashcards e jogos, de qualquer aparelho. A análise com IA é liberada para assinantes (o teste grátis não inclui IA).';
    document.getElementById('btn-paywall-assinar').textContent = jaTeve ? 'Assinar' : 'Começar teste grátis';
    document.getElementById('paywall-aviso').textContent = jaTeve
        ? `${preco ? preco + '. ' : ''}Cancele quando quiser.`
        : `Pedimos o cartão agora, mas só cobramos ${preco ? preco + ' ' : ''}depois dos ${s.diasTrial || 7} dias — e a cobrança é automática. Cancele antes do fim do teste e não pagará nada.`;
    document.getElementById('paywall-erro').style.display = 'none';
    overlay.style.display = 'flex';
}

function fecharPaywall() {
    const overlay = document.getElementById('assinatura-overlay');
    if (overlay) overlay.style.display = 'none';
}

function mostrarErroAssinatura(idEl, msg) {
    const el = document.getElementById(idEl);
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
}

async function irParaUrlStripe(endpoint, idErro) {
    try {
        const res = await fetchOriginal(endpoint, { method: 'POST' });
        const dados = await res.json();
        if (!dados.success || !dados.url) throw new Error(dados.error || 'Falha');
        window.location.href = dados.url;
    } catch (err) {
        console.error('Erro ao abrir a Stripe:', err);
        mostrarErroAssinatura(idErro, err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível continuar agora. Tente novamente.');
    }
}

async function assinarAgora() {
    const emPaywall = document.getElementById('assinatura-overlay')?.style.display === 'flex';
    await irParaUrlStripe('/api/assinatura/checkout', emPaywall ? 'paywall-erro' : 'assinatura-erro');
}

async function gerenciarAssinatura() {
    await irParaUrlStripe('/api/assinatura/portal', 'assinatura-erro');
}

// Ao voltar do checkout (?assinatura=ok) o webhook pode levar alguns segundos
// pra chegar; consulta o status algumas vezes até o acesso aparecer.
async function aguardarConfirmacaoAssinatura() {
    for (let i = 0; i < 10; i++) {
        await carregarAssinatura(false);
        if (statusAssinatura && statusAssinatura.acesso && statusAssinatura.temAssinatura) break;
        await new Promise(r => setTimeout(r, 2000));
    }
}

async function tratarRetornoDaStripe() {
    const params = new URLSearchParams(location.search);
    const retorno = params.get('assinatura');
    if (!retorno) return;
    history.replaceState(null, '', location.pathname);
    if (retorno === 'ok') {
        fecharPaywall();
        await aguardarConfirmacaoAssinatura();
    } else {
        await carregarAssinatura(false);
    }
}

async function baixarMeusDados() {
    try {
        const res = await fetch('/api/conta/exportar');
        if (!res.ok) throw new Error('Falha');
        baixarArquivoJson(await res.json(), 'meus-dados-direto-a-posse.json');
    } catch (err) {
        console.error('Erro ao baixar dados:', err);
        mostrarErroAssinatura('conta-erro', 'Não foi possível baixar seus dados agora.');
    }
}

// Limpar a conta: apaga todos os dados de estudo, mantendo a conta. Confirmação em duas
// etapas (aviso detalhado + digitar a frase), porque não há como desfazer.
async function apagarTudoDaConta() {
    const aviso = '⚠️ ATENÇÃO — ISSO NÃO PODE SER DESFEITO ⚠️\n\n' +
        'Vamos apagar TODOS os seus dados de estudo:\n' +
        '• edital, planos e tipos de estudo\n' +
        '• sessões e histórico de estudos\n' +
        '• flashcards (baralhos e cartões)\n' +
        '• jogos e pontuações\n' +
        '• respostas das questões\n' +
        '• grifos, anotações e leituras das leis\n\n' +
        'Os dados NÃO poderão ser recuperados, nem por nós. Sua conta e sua assinatura continuam ativas, e você recomeça do zero.\n\n' +
        'Quer uma cópia antes? Cancele e use "Baixar meus dados".\n\nTem certeza de que quer limpar a conta?';
    if (!confirm(aviso)) return;
    const resposta = prompt('Última confirmação. Para apagar tudo de forma definitiva, digite APAGAR TUDO (em maiúsculas):');
    if (resposta !== 'APAGAR TUDO') {
        if (resposta !== null) alert('A frase não confere. Nada foi apagado.');
        return;
    }
    try {
        const res = await fetchOriginal('/api/conta/dados', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmacao: 'APAGAR TUDO' })
        });
        const dados = await res.json();
        if (!dados.success) throw new Error(dados.error || 'Falha');
        appJaIniciado = false;
        location.reload();
    } catch (err) {
        console.error('Erro ao apagar os dados da conta:', err);
        mostrarErroAssinatura('conta-erro', err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível apagar os dados agora.');
    }
}

async function sairDaConta() {
    await fetchOriginal('/api/auth/logout', { method: 'POST' });
    appJaIniciado = false;
    location.reload();
}

// ==================================================================
// EXPORTAR / IMPORTAR EDITAL (modelo em JSON, reaproveitável por
// qualquer pessoa que queira montar o próprio edital)
// ==================================================================

function baixarArquivoJson(dados, nomeArquivo) {
    const blob = new Blob([JSON.stringify(dados, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = nomeArquivo;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

async function baixarModeloEdital() {
    try {
        const res = await fetch('/api/edital/modelo');
        const dados = await res.json();
        baixarArquivoJson(dados, 'modelo-edital-checkestudos.json');
    } catch (err) {
        console.error('Erro ao baixar modelo de edital:', err);
        alert('Não foi possível baixar o modelo agora.');
    }
}

async function exportarEditalAtual() {
    try {
        const res = await fetch(`/api/edital/exportar?plano=${encodeURIComponent(planoAtual)}`);
        const dados = await res.json();
        baixarArquivoJson(dados, `edital-${planoAtual}.json`);
    } catch (err) {
        console.error('Erro ao exportar edital:', err);
        alert('Não foi possível exportar o edital agora.');
    }
}

async function importarArquivoEdital(event) {
    const arquivo = event.target.files[0];
    if (!arquivo) return;

    const nomeArquivoEl = document.getElementById('edital-arquivo-nome');
    if (nomeArquivoEl) nomeArquivoEl.textContent = arquivo.name;

    try {
        const texto = await arquivo.text();
        const dados = JSON.parse(texto);

        const nomeSugerido = dados.nomeEdital || planoAtual;
        const plano = prompt('Importar para qual plano?', nomeSugerido);
        if (!plano) { event.target.value = ''; if (nomeArquivoEl) nomeArquivoEl.textContent = 'Nenhum arquivo selecionado'; return; }

        const res = await fetch('/api/edital/importar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dados, plano: plano.trim() })
        });
        const resultado = await res.json();
        event.target.value = '';

        if (!resultado.success) {
            alert(resultado.error || 'Não foi possível importar o arquivo.');
            return;
        }

        // Atualiza tudo na hora (sem precisar dar F5): planos, checkboxes e o
        // edital em si — mesmo se o plano importado já for o que já estava
        // selecionado (por isso não usamos trocarPlano aqui, que nesse caso
        // não faria nada).
        await carregarPlanos();
        planoAtual = resultado.plano;
        localStorage.setItem('edital_plano_atual', planoAtual);
        renderizarTabsPlanos();
        renderPlanosCheckboxes('planos-checkboxes-import', [planoAtual]);
        await carregarEdital();
        if (viewAtual === 'estudos') await carregarPainelEstudos();
        if (viewAtual === 'resumo') await carregarResumo();

        if (nomeArquivoEl) nomeArquivoEl.textContent = 'Nenhum arquivo selecionado';
        alert(`Edital importado para "${resultado.plano}": ${resultado.criados} tópico(s) novo(s), ${resultado.vinculados} já existiam e foram vinculados.`);
    } catch (err) {
        console.error('Erro ao importar edital:', err);
        event.target.value = '';
        if (nomeArquivoEl) nomeArquivoEl.textContent = 'Nenhum arquivo selecionado';
        alert('Arquivo inválido. Baixe o modelo para ver o formato esperado.');
    }
}

// ==================================================================
// TEMA (cor de destaque + modo claro/escuro, salvo no dispositivo)
// ==================================================================

const TEMAS_DISPONIVEIS = [
    { id: '', nome: 'Azul (padrão)', cor: '#2563eb' },
    { id: 'verde-claro', nome: 'Verde', cor: '#059669' },
    { id: 'roxo-claro', nome: 'Roxo', cor: '#7c3aed' },
    { id: 'rosa-claro', nome: 'Rosa', cor: '#db2777' },
    { id: 'escuro-azul', nome: 'Dark azul', cor: '#3b82f6' },
    { id: 'escuro-verde', nome: 'Dark verde', cor: '#22c55e' },
    { id: 'escuro-rosa', nome: 'Dark rosa', cor: '#f472b6' }
];

function obterTemaSalvo() {
    try {
        return localStorage.getItem('checkestudos_tema') || '';
    } catch (err) {
        return '';
    }
}

// salvarNaConta=false é usado ao APLICAR o tema que veio da própria conta
// (não faz sentido devolver pro servidor o que ele acabou de mandar).
function aplicarTema(temaId, salvarNaConta = true) {
    if (temaId) document.documentElement.setAttribute('data-tema', temaId);
    else document.documentElement.removeAttribute('data-tema');
    try { localStorage.setItem('checkestudos_tema', temaId); } catch (err) { /* segue sem salvar */ }
    if (salvarNaConta) salvarTemaNaConta(temaId);
    renderizarSeletorTema();

    // Avisa o jogo (que roda num iframe à parte, com seu próprio CSS) para
    // trocar de tema também, caso já esteja carregado.
    const iframeJogo = document.getElementById('jogo-iframe');
    if (iframeJogo && iframeJogo.contentWindow) {
        iframeJogo.contentWindow.postMessage({ tipo: 'checkestudos-tema', tema: temaId }, window.location.origin);
    }
}

// Grava o tema na conta (o localStorage sozinho some se o navegador limpar
// os dados do site). Falha de rede não atrapalha: o tema local já foi aplicado.
async function salvarTemaNaConta(temaId) {
    try {
        await fetch('/api/perfil/tema', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tema: temaId || '' })
        });
    } catch (err) {
        console.error('Erro ao salvar tema na conta:', err);
    }
}

// Ao entrar: a conta manda. Se a conta ainda não tem tema, mas este aparelho
// tem um escolhido, envia o do aparelho (migra quem já tinha escolhido antes).
function sincronizarTemaComConta(temaDaConta) {
    if (typeof temaDaConta === 'string') {
        if (temaDaConta !== obterTemaSalvo()) aplicarTema(temaDaConta, false);
    } else if (obterTemaSalvo()) {
        salvarTemaNaConta(obterTemaSalvo());
    }
}

function renderizarSeletorTema() {
    const container = document.getElementById('tema-swatches');
    if (!container) return;
    const temaAtual = obterTemaSalvo();
    container.innerHTML = TEMAS_DISPONIVEIS.map(t => `
        <button type="button" class="tema-swatch ${temaAtual === t.id ? 'ativo' : ''}"
            style="background:${t.cor}" title="${t.nome}" onclick="aplicarTema('${t.id}')"></button>
    `).join('');
}

// --- FUNDO DE TELA (tom clarinho da cor do tema, por padrão; ou neutro) ---

const FUNDOS_DISPONIVEIS = [
    { id: '', nome: 'Colorido (tom do tema)' },
    { id: 'neutro', nome: 'Neutro' }
];

function obterFundoSalvo() {
    try {
        return localStorage.getItem('checkestudos_fundo') || '';
    } catch (err) {
        return '';
    }
}

function aplicarFundo(fundoId) {
    if (fundoId) document.documentElement.setAttribute('data-fundo', fundoId);
    else document.documentElement.removeAttribute('data-fundo');
    try { localStorage.setItem('checkestudos_fundo', fundoId); } catch (err) { /* segue sem salvar */ }
    renderizarSeletorFundo();
}

function renderizarSeletorFundo() {
    const container = document.getElementById('fundo-opcoes');
    if (!container) return;
    const fundoAtual = obterFundoSalvo();
    container.innerHTML = FUNDOS_DISPONIVEIS.map(f => `
        <button type="button" class="fundo-opcao ${fundoAtual === f.id ? 'ativo' : ''}"
            onclick="aplicarFundo('${f.id}')">${f.nome}</button>
    `).join('');
}

// --- TAMANHO DO TEXTO (controle único, vale pro app inteiro) ---
// Usa a propriedade CSS "zoom" no <html> (ver style.css), que amplia a
// página toda de forma proporcional — texto, espaçamentos, ícones — sem
// precisar mexer em cada font-size do site. Guardado no localStorage,
// aplicado também no <script> do <head> (antes da página desenhar) pra não
// "piscar" no tamanho padrão a cada carregamento.
const FONTE_ESCALA_KEY = 'checkestudos_fonte_escala';
const FONTE_ESCALA_MIN = 0.8;
const FONTE_ESCALA_MAX = 1.5;
const FONTE_ESCALA_PADRAO = 1;

function obterFonteEscalaSalva() {
    try {
        const salvo = parseFloat(localStorage.getItem(FONTE_ESCALA_KEY));
        return Number.isFinite(salvo) ? salvo : FONTE_ESCALA_PADRAO;
    } catch (err) {
        return FONTE_ESCALA_PADRAO;
    }
}

function aplicarFonteEscala(escala) {
    const valor = Math.round(Math.min(FONTE_ESCALA_MAX, Math.max(FONTE_ESCALA_MIN, escala)) * 100) / 100;
    document.documentElement.style.setProperty('--fonte-escala', valor);
    try { localStorage.setItem(FONTE_ESCALA_KEY, String(valor)); } catch (err) { /* segue sem salvar */ }
    atualizarRotuloFonteEscala();
}

function ajustarFonteEscala(delta) {
    aplicarFonteEscala(obterFonteEscalaSalva() + delta);
}

function redefinirFonteEscala() {
    aplicarFonteEscala(FONTE_ESCALA_PADRAO);
}

function atualizarRotuloFonteEscala() {
    const el = document.getElementById('fonte-escala-valor');
    if (el) el.textContent = `${Math.round(obterFonteEscalaSalva() * 100)}%`;
}

// --- TAMANHO DO TEXTO DO CARTÃO (só o campo de digitação do modal "Novo cartão") ---
// Controle separado do de cima: mexe só no font-size do ".editor-campo" (ver
// style.css), sem dar zoom no resto do modal. Também guardado no localStorage
// e restaurado cedo no <script> do <head>, pra não "piscar" no tamanho padrão.
const FONTE_EDITOR_ESCALA_KEY = 'checkestudos_fonte_editor_escala';
const FONTE_EDITOR_ESCALA_MIN = 0.8;
const FONTE_EDITOR_ESCALA_MAX = 2;
const FONTE_EDITOR_ESCALA_PADRAO = 1;

function obterFonteEditorEscalaSalva() {
    try {
        const salvo = parseFloat(localStorage.getItem(FONTE_EDITOR_ESCALA_KEY));
        return Number.isFinite(salvo) ? salvo : FONTE_EDITOR_ESCALA_PADRAO;
    } catch (err) {
        return FONTE_EDITOR_ESCALA_PADRAO;
    }
}

function aplicarFonteEditorEscala(escala) {
    const valor = Math.round(Math.min(FONTE_EDITOR_ESCALA_MAX, Math.max(FONTE_EDITOR_ESCALA_MIN, escala)) * 100) / 100;
    document.documentElement.style.setProperty('--fonte-editor-escala', valor);
    try { localStorage.setItem(FONTE_EDITOR_ESCALA_KEY, String(valor)); } catch (err) { /* segue sem salvar */ }
}

function ajustarFonteEditorCartao(delta) {
    aplicarFonteEditorEscala(obterFonteEditorEscalaSalva() + delta);
}

// --- PLANOS ---

async function carregarPlanos() {
    try {
        const res = await fetch('/api/planos');
        planosDisponiveis = await res.json();
    } catch (err) {
        console.error("Erro ao carregar planos:", err);
        planosDisponiveis = [];
    }

    if (planosDisponiveis.length === 0) {
        // Nenhum plano cadastrado ainda: cria o plano padrão "TRT"
        await fetch('/api/planos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nome: 'TRT' })
        });
        const res = await fetch('/api/planos');
        planosDisponiveis = await res.json();
    }

    const nomesPlanos = planosDisponiveis.map(p => p.nome);
    if (!planoAtual || !nomesPlanos.includes(planoAtual)) {
        planoAtual = nomesPlanos[0];
        localStorage.setItem('edital_plano_atual', planoAtual);
    }

    renderizarTabsPlanos();
    renderPlanosCheckboxes('planos-checkboxes-import', [planoAtual]);
    atualizarBarraSelecaoEdital();
}

// Visual igual ao das pílulas do Resumo (escopo-pill) — só que aqui é sempre
// um plano por vez (sem "Geral"). O botão de renomear (✎) só aparece na aba
// Edital, que é onde faz sentido editar o edital em si.
function renderizarTabsPlanos() {
    const nav = document.getElementById('planos-tabs');
    if (!nav) return;
    nav.innerHTML = '';

    const mostrarRenomear = viewAtual === 'edital';

    planosDisponiveis.forEach(plano => {
        const wrap = document.createElement('div');
        wrap.className = 'plano-tab-wrap';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'escopo-pill' + (plano.nome === planoAtual ? ' ativo' : '');
        btn.innerHTML = `<span class="escopo-pill-icone">📘</span> ${plano.nome}`;
        btn.onclick = () => trocarPlano(plano.nome);
        wrap.appendChild(btn);

        if (mostrarRenomear) {
            const btnRenomear = document.createElement('button');
            btnRenomear.type = 'button';
            btnRenomear.className = 'plano-tab-renomear';
            btnRenomear.textContent = '✎';
            btnRenomear.title = `Renomear "${plano.nome}"`;
            btnRenomear.onclick = (ev) => { ev.stopPropagation(); renomearPlano(plano.nome); };
            wrap.appendChild(btnRenomear);

            const btnExcluir = document.createElement('button');
            btnExcluir.type = 'button';
            btnExcluir.className = 'plano-tab-excluir';
            btnExcluir.textContent = '🗑️';
            btnExcluir.title = `Excluir "${plano.nome}"`;
            btnExcluir.onclick = (ev) => { ev.stopPropagation(); excluirPlano(plano.nome); };
            wrap.appendChild(btnExcluir);
        }

        nav.appendChild(wrap);
    });

    const btnNovo = document.createElement('button');
    btnNovo.type = 'button';
    btnNovo.className = 'escopo-pill plano-tab-novo';
    btnNovo.textContent = '+ Novo plano';
    btnNovo.onclick = criarPlano;
    nav.appendChild(btnNovo);
}

// Renomeia um plano (edital) já existente — o backend já cuida de atualizar
// o nome em todos os tópicos que referenciam esse plano, então aqui é só
// recarregar tudo depois de confirmar.
async function renomearPlano(nomeAtual) {
    const novoNome = prompt('Novo nome para este plano/edital:', nomeAtual);
    if (!novoNome || !novoNome.trim() || novoNome.trim() === nomeAtual) return;
    const nomeFinal = novoNome.trim();

    if (planosDisponiveis.some(p => p.nome === nomeFinal)) {
        return alert(`Já existe um plano chamado "${nomeFinal}".`);
    }

    const res = await fetch(`/api/planos/${encodeURIComponent(nomeAtual)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: nomeFinal })
    });
    const resultado = await res.json();
    if (!resultado.success) return alert(resultado.error || 'Não foi possível renomear o plano.');

    if (planoAtual === nomeAtual) {
        planoAtual = nomeFinal;
        localStorage.setItem('edital_plano_atual', planoAtual);
    }

    await carregarPlanos();
    await carregarEdital();
    if (viewAtual === 'estudos') await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();
}

// Exclui um plano de estudos. O backend já cuida de: apagar os tópicos que
// pertenciam SOMENTE a esse plano, e apenas desvincular (mantendo) os que são
// compartilhados com outros planos. Não deixa excluir o último plano restante,
// já que o app sempre espera ter pelo menos um.
async function excluirPlano(nome) {
    if (planosDisponiveis.length <= 1) {
        alert('Não é possível excluir o único plano de estudos que você tem. Crie outro plano antes de excluir este.');
        return;
    }

    const confirmar = confirm(
        `Excluir o plano "${nome}"?\n\n` +
        `Tópicos que pertencem SOMENTE a esse plano serão apagados. Tópicos ` +
        `compartilhados com outros planos continuam existindo normalmente neles.\n\n` +
        `ATENÇÃO: as sessões de estudo registradas nesses tópicos também serão apagadas ` +
        `(Estudos, Resumo, Estatísticas, Análise e revisões).\n\n` +
        `Essa ação não pode ser desfeita.`
    );
    if (!confirmar) return;

    const res = await fetch(`/api/planos/${encodeURIComponent(nome)}`, { method: 'DELETE' });
    const resultado = await res.json();
    if (!resultado.success) {
        alert(resultado.error || 'Não foi possível excluir o plano.');
        return;
    }

    avisarSessoesRemovidasPorEdital(resultado);
    if (planoAtual === nome) {
        planoAtual = null;
        localStorage.removeItem('edital_plano_atual');
    }

    await carregarPlanos();
    await carregarEdital();
    if (viewAtual === 'estudos') await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();
}

async function trocarPlano(nome) {
    if (nome === planoAtual) return;
    planoAtual = nome;
    localStorage.setItem('edital_plano_atual', planoAtual);
    modoSelecaoEdital = false;
    itensSelecionadosEdital.clear();
    atualizarBarraSelecaoEdital();
    renderizarTabsPlanos();
    atualizarCabecalhoPlanoAtual();
    renderPlanosCheckboxes('planos-checkboxes-import', [planoAtual]);
    await carregarEdital();
    if (viewAtual === 'estudos') await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();
}

async function criarPlano() {
    const nome = prompt("Nome do novo plano de estudos (ex: ENAM):");
    if (!nome || !nome.trim()) return;

    const res = await fetch('/api/planos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: nome.trim() })
    });
    const data = await res.json();
    if (data.success) {
        await carregarPlanos();
        await trocarPlano(data.plano.nome);
    }
}

// Renderiza um grupo de checkboxes com os planos disponíveis dentro do container informado
function renderPlanosCheckboxes(containerId, planosMarcados) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = planosDisponiveis.map(plano => `
        <label class="plano-checkbox">
            <input type="checkbox" value="${plano.nome}" ${planosMarcados.includes(plano.nome) ? 'checked' : ''}>
            ${plano.nome}
        </label>
    `).join('');
}

function lerPlanosMarcados(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return [];
    return Array.from(container.querySelectorAll('input[type="checkbox"]:checked')).map(el => el.value);
}

// --- TÓPICOS DO EDITAL ---

async function carregarEdital() {
    try {
        const res = await fetch(`/api/edital?plano=${encodeURIComponent(planoAtual)}`);
        const dados = await res.json();
        itensAtuais = dados;
        renderizar(dados);
    } catch (err) {
        console.error("Erro ao carregar edital:", err);
    }
}

// Conta quantas "unidades" de progresso um tópico representa e quantas já
// foram concluídas — um tópico normal vale 1 unidade (seu próprio check);
// um tópico com subtópicos vale um pra cada subtópico (o check do tópico em
// si deixa de existir, ele vira só um container).
function contarProgressoItem(item) {
    if (Array.isArray(item.subtopicos) && item.subtopicos.length > 0) {
        return { total: item.subtopicos.length, concluidos: item.subtopicos.filter(s => s.concluido).length };
    }
    return { total: 1, concluidos: item.concluido ? 1 : 0 };
}

function renderizar(itens) {
    const lista = document.getElementById('lista-edital');
    lista.innerHTML = '';

    // Agrupar itens por matéria
    const grupos = itens.reduce((acc, item) => {
        acc[item.materia] = acc[item.materia] || [];
        acc[item.materia].push(item);
        return acc;
    }, {});

    // Progresso Geral para o Header do App (apenas do plano selecionado)
    let totalGeral = 0;
    let concluidosGeral = 0;
    itens.forEach(item => {
        const { total, concluidos } = contarProgressoItem(item);
        totalGeral += total;
        concluidosGeral += concluidos;
    });

    for (const materia in grupos) {
        // Por padrão as matérias começam fechadas (menos poluição visual ao
        // abrir a aba) — só ficam abertas se a pessoa já clicou pra expandir
        // antes (fica salvo por matéria no localStorage).
        const estaMinimizado = materia in estadosMinimizados ? estadosMinimizados[materia] : true;
        let totalMat = 0;
        let concluidosMat = 0;
        grupos[materia].forEach(item => {
            const { total, concluidos } = contarProgressoItem(item);
            totalMat += total;
            concluidosMat += concluidos;
        });

        // CÁLCULO DA PORCENTAGEM DA MATÉRIA
        const percMat = totalMat > 0 ? Math.round((concluidosMat / totalMat) * 100) : 0;

        const divMateria = document.createElement('div');
        divMateria.className = 'materia-group';

        divMateria.innerHTML = `
            <div class="materia-header" onclick="toggleMateria('${escaparParaOnclick(materia)}')" style="cursor:pointer; display:flex; justify-content:space-between; align-items:center;">
                <div class="materia-info">
                    <span class="seta">${estaMinimizado ? '▶' : '▼'}</span>
                    <strong class="materia-title">${escaparHtml(materia)}</strong>
                    <button type="button" class="btn-renomear-materia" title="Renomear matéria &quot;${escaparHtml(materia)}&quot;"
                        onclick="event.stopPropagation(); renomearMateria('${escaparParaOnclick(materia)}')">✎</button>
                    <span class="stats-label">(${concluidosMat}/${totalMat}) - ${percMat}%</span>
                </div>
                <button type="button" class="btn-add-topico-materia" title="Adicionar tópico em ${escaparHtml(materia)}"
                    onclick="event.stopPropagation(); abrirModalNovoTopico('${escaparParaOnclick(materia)}')">+ Tópico</button>
            </div>
            <div class="materia-content" style="display: ${estaMinimizado ? 'none' : 'block'}">
                ${grupos[materia].map(item => renderizarItemEdital(item)).join('')}
            </div>
        `;
        lista.appendChild(divMateria);
    }

    // Atualiza a Barra de Progresso Principal (do plano selecionado)
    const percGeral = totalGeral > 0 ? (concluidosGeral / totalGeral * 100).toFixed(1) : 0;
    const progressFill = document.getElementById('progress-fill');
    if (progressFill) progressFill.style.width = `${percGeral}%`;

    const progressText = document.getElementById('progress-text');
    if (progressText) progressText.innerText = `${concluidosGeral}/${totalGeral} (${percGeral}%)`;
}

// Renderiza uma linha de tópico do Edital — com subtópicos (container
// expansível, sem check próprio) ou sem (item normal, como sempre foi).
function renderizarItemEdital(item) {
    const temSubtopicos = Array.isArray(item.subtopicos) && item.subtopicos.length > 0;
    const badgePlanos = item.planos && item.planos.length > 1
        ? `<span class="badge-compartilhado" title="Compartilhado entre: ${item.planos.join(', ')}">⇄ ${item.planos.join(' + ')}</span>`
        : '';

    if (temSubtopicos) {
        const concluidosSub = item.subtopicos.filter(s => s.concluido).length;
        const totalSub = item.subtopicos.length;
        const expandido = topicosExpandidosEdital.has(item._id);

        return `
            <div class="item-check item-com-subtopicos ${modoSelecaoEdital && itensSelecionadosEdital.has(item._id) ? 'selecionado' : ''}">
                <div class="topico-com-subtopicos-header" onclick="${modoSelecaoEdital ? `toggleSelecaoItemEdital('${item._id}', !itensSelecionadosEdital.has('${item._id}'))` : `toggleSubtopicosExpandido('${item._id}')`}">
                    ${modoSelecaoEdital ? `
                        <input type="checkbox" class="checkbox-selecao-item" ${itensSelecionadosEdital.has(item._id) ? 'checked' : ''}
                            onclick="event.stopPropagation()" onchange="toggleSelecaoItemEdital('${item._id}', this.checked)">
                    ` : `<span class="seta-subtopicos">${expandido ? '▾' : '▸'}</span>`}
                    <span class="topico-texto">
                        ${escaparHtml(item.topico)}
                        <span class="subtopicos-contador">(${concluidosSub}/${totalSub})</span>
                        ${badgePlanos}
                    </span>
                    ${modoSelecaoEdital ? '' : `
                        <div class="actions">
                            <button class="btn-edit" onclick="event.stopPropagation(); abrirModalEdicao('${item._id}')">✎</button>
                            <button class="btn-delete" onclick="event.stopPropagation(); deletarTopico('${item._id}')">🗑️</button>
                        </div>
                    `}
                </div>
                ${expandido && !modoSelecaoEdital ? `
                    <div class="subtopicos-lista">
                        ${item.subtopicos.map(sub => `
                            <div class="subtopico-item ${sub.concluido ? 'done' : ''}">
                                <input type="checkbox" ${sub.concluido ? 'checked' : ''}
                                    onchange="toggleCheckSubtopico('${item._id}', '${sub.id}', this.checked)">
                                <span class="subtopico-texto">${escaparHtml(sub.texto)}</span>
                                <button type="button" class="btn-delete-subtopico" onclick="removerSubtopico('${item._id}', '${sub.id}')" title="Remover subtópico">✕</button>
                            </div>
                        `).join('')}
                        <div class="subtopico-add-linha">
                            <textarea id="novo-subtopico-${item._id}" placeholder="Novo(s) subtópico(s) — um por linha" rows="2"></textarea>
                            <button type="button" class="btn-secundario" onclick="adicionarSubtopicos('${item._id}')">+ Adicionar</button>
                        </div>
                    </div>
                ` : ''}
            </div>
        `;
    }

    // Um tópico "normal" (sem subtópicos ainda) também pode ganhar
    // subtópicos digitados livremente — não só dividindo o texto por ";".
    // A caixinha de adicionar abre/fecha reaproveitando o mesmo Set de
    // "expandidos" usado pelos tópicos que já têm subtópicos.
    const caixaAddAberta = topicosExpandidosEdital.has(item._id);

    return `
        <div class="item-check ${item.concluido ? 'done' : ''} ${modoSelecaoEdital && itensSelecionadosEdital.has(item._id) ? 'selecionado' : ''}">
            ${modoSelecaoEdital ? `
                <input type="checkbox" class="checkbox-selecao-item" ${itensSelecionadosEdital.has(item._id) ? 'checked' : ''}
                    onchange="toggleSelecaoItemEdital('${item._id}', this.checked)">
            ` : `
                <input type="checkbox" ${item.concluido ? 'checked' : ''}
                    onchange="toggleCheck('${item._id}', this.checked)">
            `}
            <span class="topico-texto" onclick="${modoSelecaoEdital ? `toggleSelecaoItemEdital('${item._id}', !itensSelecionadosEdital.has('${item._id}'))` : `abrirModalEdicao('${item._id}')`}">
                ${escaparHtml(item.topico)}
                ${badgePlanos}
            </span>
            ${modoSelecaoEdital ? '' : `
                <div class="actions">
                    <button class="btn-quebrar" onclick="toggleSubtopicosExpandido('${item._id}')" title="Adicionar subtópico(s) a esse tópico">➕≡</button>
                    <button class="btn-edit" onclick="abrirModalEdicao('${item._id}')">✎</button>
                    <button class="btn-delete" onclick="deletarTopico('${item._id}')">🗑️</button>
                </div>
            `}
        </div>
        ${caixaAddAberta && !modoSelecaoEdital ? `
            <div class="subtopico-add-linha subtopico-add-linha-solta">
                <textarea id="novo-subtopico-${item._id}" placeholder="Novo(s) subtópico(s) — um por linha" rows="2"></textarea>
                <div class="subtopico-add-linha-acoes">
                    <button type="button" class="btn-secundario" onclick="adicionarSubtopicos('${item._id}')">+ Adicionar</button>
                    <button type="button" class="btn-quebrar" onclick="quebrarEmSubtopicos('${item._id}')" title="Em vez de digitar, dividir o texto atual do tópico (separado por ;) em subtópicos">⋮≡ Dividir texto atual</button>
                </div>
            </div>
        ` : ''}
    `;
}

// --- FUNÇÕES DE INTERAÇÃO ---

async function toggleCheck(id, concluido) {
    // O tópico é um único documento, mesmo quando compartilhado entre planos,
    // então marcar/desmarcar aqui reflete automaticamente em todos os planos
    // que compartilham esse tópico.
    await fetch(`/api/edital/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ concluido })
    });
    carregarEdital();
}

function abrirModalEdicao(id) {
    const item = itensAtuais.find(i => i._id === id);
    if (!item) return;

    idEmEdicao = id;
    document.getElementById('modal-materia-input').value = item.materia;
    document.getElementById('modal-topico-input').value = item.topico;
    renderPlanosCheckboxes('planos-checkboxes-modal', item.planos || []);
    document.getElementById('modal-overlay').style.display = 'flex';
}

function fecharModalEdicao() {
    idEmEdicao = null;
    document.getElementById('modal-overlay').style.display = 'none';
}

async function salvarEdicaoTopico() {
    if (!idEmEdicao) return;

    const materia = document.getElementById('modal-materia-input').value.trim();
    const topico = document.getElementById('modal-topico-input').value.trim();
    const planos = lerPlanosMarcados('planos-checkboxes-modal');

    if (!materia || !topico) return alert("Preencha matéria e tópico!");
    if (planos.length === 0) return alert("Selecione ao menos um plano para este tópico!");

    await fetch(`/api/edital/item/${idEmEdicao}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topico, materia, planos })
    });

    fecharModalEdicao();
    carregarEdital();
}

// Depois de remover algo do edital o servidor apaga as sessões de estudo que ficaram sem
// nenhum tópico. Avisa quantas saíram e recarrega o que estiver aberto, pra não sobrar dado velho.
function avisarSessoesRemovidasPorEdital(resultado) {
    const n = resultado && resultado.sessoesRemovidas;
    if (n > 0) alert(`${n} sessão(ões) de estudo ligada(s) ao que você removeu também ${n === 1 ? 'foi apagada' : 'foram apagadas'}.`);
    atualizarStreak();
    if (viewAtual === 'estudos') carregarPainelEstudos();
    if (viewAtual === 'resumo') carregarResumo();
    if (viewAtual === 'estatisticas') carregarEstatisticas();
}

async function deletarTopico(id) {
    if (confirm("Deseja excluir este tópico? (Ele será removido de todos os planos aos quais pertence)\n\nATENÇÃO: as sessões de estudo registradas apenas nele também serão apagadas (Estudos, Resumo, Estatísticas, Análise e revisões). Isso não pode ser desfeito.")) {
        const res = await fetch(`/api/edital/item/${id}`, { method: 'DELETE' });
        const resultado = await res.json().catch(() => ({}));
        avisarSessoesRemovidasPorEdital(resultado);
        carregarEdital();
    }
}

// --- SUBTÓPICOS ---
// Um tópico com texto corrido demais (várias coisas separadas por ";")
// pode ser dividido em vários subtópicos, cada um com seu próprio check.

function toggleSubtopicosExpandido(id) {
    if (topicosExpandidosEdital.has(id)) topicosExpandidosEdital.delete(id);
    else topicosExpandidosEdital.add(id);
    carregarEdital();
}

async function toggleCheckSubtopico(topicoId, subId, concluido) {
    await fetch(`/api/edital/item/${topicoId}/subtopicos/${subId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ concluido })
    });
    carregarEdital();
}

async function adicionarSubtopicos(topicoId) {
    const textarea = document.getElementById(`novo-subtopico-${topicoId}`);
    if (!textarea) return;
    const textos = textarea.value.split('\n').map(t => t.trim()).filter(t => t !== '');
    if (textos.length === 0) return;

    await fetch(`/api/edital/item/${topicoId}/subtopicos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ textos })
    });
    topicosExpandidosEdital.add(topicoId);
    carregarEdital();
}

async function removerSubtopico(topicoId, subId) {
    if (!confirm('Remover esse subtópico?\n\nATENÇÃO: sessões de estudo registradas apenas nele também serão apagadas.')) return;
    const res = await fetch(`/api/edital/item/${topicoId}/subtopicos/${subId}`, { method: 'DELETE' });
    avisarSessoesRemovidasPorEdital(await res.json().catch(() => ({})));
    topicosExpandidosEdital.add(topicoId);
    carregarEdital();
}

// Divide o texto atual do tópico em vários subtópicos, separando por ";" —
// pensado pra casos tipo "Coesão e coerência textuais; mecanismos de
// referenciação, substituição e retomada; conectores e sequenciação
// textual; tempos e modos verbais". O texto do tópico principal continua o
// mesmo depois (pode ser encurtado depois, editando pelo ✎), só os
// subtópicos são criados.
async function quebrarEmSubtopicos(id) {
    const item = itensAtuais.find(i => i._id === id);
    if (!item) return;

    const partes = (item.topico || '').split(';').map(p => p.trim()).filter(p => p !== '');
    if (partes.length < 2) {
        return alert('Não encontrei pelo menos 2 partes separadas por ";" no texto desse tópico. Se quiser, edite o texto do tópico (✎) separando as partes por ";" e tente de novo.');
    }

    if (!confirm(`Isso vai criar ${partes.length} subtópicos a partir desse texto:\n\n${partes.map(p => `• ${p}`).join('\n')}\n\nO texto do tópico principal continua o mesmo (você pode encurtar depois, editando com o ✎). Continuar?`)) {
        return;
    }

    await fetch(`/api/edital/item/${id}/subtopicos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ textos: partes })
    });
    topicosExpandidosEdital.add(id);
    carregarEdital();
}

function toggleMateria(materia) {
    // Mesma regra de "fechado por padrão" usada na renderização — sem isso,
    // o primeiro clique numa matéria nova (que já aparece fechada, mas nunca
    // foi gravada no localStorage) marcaria ela como fechada de novo, e o
    // clique pareceria não fazer nada.
    const estaMinimizadoAtual = materia in estadosMinimizados ? estadosMinimizados[materia] : true;
    estadosMinimizados[materia] = !estaMinimizadoAtual;
    localStorage.setItem('editais_minimizados', JSON.stringify(estadosMinimizados));
    carregarEdital();
}

// Renomeia uma matéria — vale pra TODOS os planos que compartilham essa
// matéria (ela não é vinculada a um plano só), já que é só um texto comum a
// vários tópicos. A cor customizada da matéria (se tiver) migra junto.
async function renomearMateria(materiaAtual) {
    const novoNome = prompt(`Novo nome para a matéria "${materiaAtual}" (isso muda o nome em todos os planos que usam essa matéria):`, materiaAtual);
    if (!novoNome || !novoNome.trim() || novoNome.trim() === materiaAtual) return;
    const nomeFinal = novoNome.trim();

    const res = await fetch('/api/edital/materia', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ materiaAtual, novoNome: nomeFinal })
    });
    const resultado = await res.json();
    if (!resultado.success) return alert(resultado.error || 'Não foi possível renomear a matéria.');

    // Preserva o estado de aberta/fechada da matéria com o novo nome
    if (materiaAtual in estadosMinimizados) {
        estadosMinimizados[nomeFinal] = estadosMinimizados[materiaAtual];
        delete estadosMinimizados[materiaAtual];
        localStorage.setItem('editais_minimizados', JSON.stringify(estadosMinimizados));
    }

    await carregarMateriasCores();
    await carregarEdital();
    if (viewAtual === 'estudos') await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();
}

// --- SELEÇÃO EM MASSA (migrar vários tópicos de uma vez para outro plano) ---

function alternarModoSelecaoEdital() {
    modoSelecaoEdital = !modoSelecaoEdital;
    if (!modoSelecaoEdital) itensSelecionadosEdital.clear();
    atualizarBarraSelecaoEdital();
    carregarEdital();
}

function cancelarSelecaoEdital() {
    modoSelecaoEdital = false;
    itensSelecionadosEdital.clear();
    atualizarBarraSelecaoEdital();
    carregarEdital();
}

function toggleSelecaoItemEdital(id, marcado) {
    if (marcado) itensSelecionadosEdital.add(id);
    else itensSelecionadosEdital.delete(id);
    atualizarBarraSelecaoEdital();
    carregarEdital();
}

function atualizarBarraSelecaoEdital() {
    const btnToggle = document.getElementById('btn-toggle-selecao-edital');
    const acoes = document.getElementById('edital-selecao-acoes');
    const contador = document.getElementById('edital-selecao-contador');
    const planosBox = document.getElementById('edital-selecao-planos');
    if (!btnToggle || !acoes) return;

    btnToggle.textContent = modoSelecaoEdital ? '✖ Sair da seleção' : '☑️ Selecionar vários';
    acoes.style.display = modoSelecaoEdital ? 'flex' : 'none';
    contador.textContent = `${itensSelecionadosEdital.size} selecionado(s)`;

    if (planosBox) {
        planosBox.innerHTML = planosDisponiveis.map(plano => `
            <button type="button" class="btn-secundario" onclick="adicionarSelecionadosAoPlano('${plano.nome.replace(/'/g, "\\'")}')">
                + Vincular ao ${plano.nome}
            </button>
        `).join('');
    }
}

// Vincula todos os tópicos selecionados também ao plano informado, sem
// remover os planos que eles já têm (ex: um monte de tópicos do TRT
// passam a valer para o ENAM também).
async function adicionarSelecionadosAoPlano(nomePlano) {
    if (itensSelecionadosEdital.size === 0) return;
    if (!confirm(`Vincular ${itensSelecionadosEdital.size} tópico(s) selecionado(s) também ao plano "${nomePlano}"?`)) return;

    await fetch('/api/edital/bulk-plano', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(itensSelecionadosEdital), plano: nomePlano })
    });

    modoSelecaoEdital = false;
    itensSelecionadosEdital.clear();
    atualizarBarraSelecaoEdital();
    await carregarEdital();
}

// --- ADICIONAR TÓPICO(S) A UMA MATÉRIA (existente, via seletor, ou nova) ---
// Substitui o antigo formulário de "Importar Tópicos" (texto livre sem
// seleção), que causava duplicidade de matéria quando o nome digitado não
// batia exatamente (espaços, maiúsculas etc.) com uma matéria já existente.

let materiasExistentesCache = [];

// Busca TODAS as matérias do usuário (não só as do plano selecionado no
// momento), já que o seletor precisa oferecer qualquer matéria existente,
// independente de qual aba/plano estava ativo ao abrir o modal.
async function carregarMateriasExistentes() {
    try {
        const res = await fetch('/api/edital');
        const todos = await res.json();
        const nomes = Array.from(new Set(
            todos.map(i => (i.materia || '').trim()).filter(m => m !== '')
        ));
        materiasExistentesCache = nomes.sort((a, b) => a.localeCompare(b, 'pt-BR'));
    } catch (err) {
        console.error('Erro ao carregar matérias existentes:', err);
        materiasExistentesCache = [];
    }
}

async function abrirModalNovoTopico(materiaPreSelecionada) {
    await carregarMateriasExistentes();

    const select = document.getElementById('novo-topico-materia-select');
    const inputNova = document.getElementById('novo-topico-materia-nova');

    const opcoesExistentes = materiasExistentesCache.map(m =>
        `<option value="${m.replace(/"/g, '&quot;')}">${m}</option>`
    ).join('');
    select.innerHTML = opcoesExistentes + `<option value="__nova__">+ Nova matéria...</option>`;

    inputNova.style.display = 'none';
    inputNova.value = '';

    if (materiaPreSelecionada && materiasExistentesCache.includes(materiaPreSelecionada)) {
        select.value = materiaPreSelecionada;
    } else if (materiaPreSelecionada) {
        select.value = '__nova__';
        inputNova.style.display = 'block';
        inputNova.value = materiaPreSelecionada;
    } else if (materiasExistentesCache.length === 0) {
        select.value = '__nova__';
        inputNova.style.display = 'block';
    }

    document.getElementById('novo-topico-bulk-input').value = '';
    renderPlanosCheckboxes('planos-checkboxes-novo-topico', [planoAtual]);
    document.getElementById('modal-novo-topico-overlay').style.display = 'flex';
}

function onMudarMateriaNovoTopico() {
    const select = document.getElementById('novo-topico-materia-select');
    const inputNova = document.getElementById('novo-topico-materia-nova');
    inputNova.style.display = select.value === '__nova__' ? 'block' : 'none';
}

function fecharModalNovoTopico() {
    document.getElementById('modal-novo-topico-overlay').style.display = 'none';
}

async function salvarNovoTopico() {
    const select = document.getElementById('novo-topico-materia-select');
    let materia = select.value;
    if (materia === '__nova__') {
        materia = document.getElementById('novo-topico-materia-nova').value.trim();
    }
    const textoBruto = document.getElementById('novo-topico-bulk-input').value;
    let planos = lerPlanosMarcados('planos-checkboxes-novo-topico');

    if (!materia || !textoBruto.trim()) return alert("Selecione (ou digite) a matéria e preencha ao menos um tópico!");
    if (planos.length === 0) planos = [planoAtual];

    await fetch('/api/edital/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ materia, textoBruto, planos })
    });

    fecharModalNovoTopico();
    await carregarEdital();
    if (viewAtual === 'estudos') await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();
}

// --- SUGESTÃO DE EDITAL A PARTIR DE PDF (IA) ---
// Manda o PDF pro servidor, que extrai o texto e pede pra IA organizar em
// matérias/tópicos. O resultado é só uma sugestão editável — nada é salvo
// no banco até a pessoa revisar e confirmar a importação no modal.

let sugestaoEditalAtual = null; // { formato, nomeEdital, materias: [{materia, topicos}] }
let sugestaoPdfProgressoIntervalo = null;

// Não temos progresso real do servidor (é uma única chamada que só responde
// no final), então simula um avanço que desacelera perto do topo — sobe
// rápido no começo e vai ficando mais devagar, sem nunca completar sozinho,
// só "arrematando" pra 100% quando a resposta chega de verdade.
function iniciarProgressoSugestaoPdf() {
    const barra = document.getElementById('sugestao-pdf-progresso-barra');
    const fundo = document.getElementById('sugestao-pdf-progresso-fundo');
    if (!barra || !fundo) return;

    let progresso = 0;
    fundo.style.display = 'block';
    barra.style.width = '0%';

    if (sugestaoPdfProgressoIntervalo) clearInterval(sugestaoPdfProgressoIntervalo);
    sugestaoPdfProgressoIntervalo = setInterval(() => {
        const restante = 92 - progresso;
        progresso += Math.max(0.3, restante * 0.06);
        if (progresso > 92) progresso = 92;
        barra.style.width = `${progresso}%`;
    }, 400);
}

function finalizarProgressoSugestaoPdf(sucesso) {
    if (sugestaoPdfProgressoIntervalo) {
        clearInterval(sugestaoPdfProgressoIntervalo);
        sugestaoPdfProgressoIntervalo = null;
    }
    const barra = document.getElementById('sugestao-pdf-progresso-barra');
    const fundo = document.getElementById('sugestao-pdf-progresso-fundo');
    if (!barra || !fundo) return;
    if (sucesso) {
        barra.style.width = '100%';
        setTimeout(() => { fundo.style.display = 'none'; barra.style.width = '0%'; }, 500);
    } else {
        fundo.style.display = 'none';
        barra.style.width = '0%';
    }
}

async function gerarSugestaoEditalPdf(event) {
    const arquivo = event.target.files[0];
    if (!arquivo) return;

    const nomeEl = document.getElementById('edital-pdf-nome');
    const statusEl = document.getElementById('sugestao-pdf-status');
    const botaoLabel = document.querySelector('label[for="edital-pdf-input"]');
    if (nomeEl) nomeEl.textContent = arquivo.name;
    if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.textContent = '🧠 Lendo o PDF e gerando a sugestão... isso pode levar até 1 minuto.';
    }
    if (botaoLabel) botaoLabel.classList.add('arquivo-botao-desabilitado');
    iniciarProgressoSugestaoPdf();

    try {
        const formData = new FormData();
        formData.append('arquivo', arquivo);

        const res = await fetch('/api/edital/sugestao-pdf', { method: 'POST', body: formData });
        const resultado = await res.json();

        event.target.value = '';
        if (nomeEl) nomeEl.textContent = 'Nenhum arquivo selecionado';
        if (statusEl) statusEl.style.display = 'none';
        if (botaoLabel) botaoLabel.classList.remove('arquivo-botao-desabilitado');
        finalizarProgressoSugestaoPdf(resultado.success);

        if (!resultado.success) {
            alert(resultado.error || 'Não foi possível gerar a sugestão a partir desse PDF.');
            return;
        }

        abrirModalSugestaoEdital(resultado.dados);
    } catch (err) {
        console.error('Erro ao gerar sugestão de edital a partir de PDF:', err);
        event.target.value = '';
        if (nomeEl) nomeEl.textContent = 'Nenhum arquivo selecionado';
        if (statusEl) statusEl.style.display = 'none';
        if (botaoLabel) botaoLabel.classList.remove('arquivo-botao-desabilitado');
        finalizarProgressoSugestaoPdf(false);
        alert('Não foi possível processar esse PDF agora.');
    }
}

function abrirModalSugestaoEdital(dados) {
    sugestaoEditalAtual = dados;
    document.getElementById('sugestao-plano-input').value = dados.nomeEdital || planoAtual;
    renderizarBlocosMateriaSugestao();
    document.getElementById('modal-sugestao-edital-overlay').style.display = 'flex';
}

function fecharModalSugestaoEdital() {
    sugestaoEditalAtual = null;
    document.getElementById('modal-sugestao-edital-overlay').style.display = 'none';
}

// Um tópico sugerido pode vir como string solta (formato antigo/manual) ou
// como {topico, subtopicos} (formato novo, usado pela sugestão via PDF —
// já divide o parágrafo denso do edital em partes menores e legíveis). Pra
// continuar editável como texto simples (igual sempre foi), cada subtópico
// vira uma linha indentada logo abaixo do tópico principal.
function formatarTopicosParaTextarea(topicos) {
    return (topicos || []).map(t => {
        if (typeof t === 'string') return t;
        const linhas = [(t.topico || '').trim()];
        (t.subtopicos || []).forEach(s => { if ((s || '').trim()) linhas.push(`    - ${s.trim()}`); });
        return linhas.join('\n');
    }).filter(bloco => bloco.trim() !== '').join('\n');
}

// Lê de volta o texto editado: uma linha sem indentação é um novo tópico;
// uma linha indentada (começando com espaços/tab, com ou sem "-") vira
// subtópico do tópico anterior.
function lerTopicosDoTextarea(texto) {
    const topicos = [];
    for (const linhaBruta of texto.split('\n')) {
        if (linhaBruta.trim() === '') continue;
        const ehSubtopico = /^\s+/.test(linhaBruta) && topicos.length > 0;
        if (ehSubtopico) {
            const conteudo = linhaBruta.replace(/^\s+[-•]?\s*/, '').trim();
            if (conteudo) topicos[topicos.length - 1].subtopicos.push(conteudo);
        } else {
            topicos.push({ topico: linhaBruta.trim(), subtopicos: [] });
        }
    }
    return topicos;
}

function renderizarBlocosMateriaSugestao() {
    const container = document.getElementById('sugestao-materias-lista');
    if (!container || !sugestaoEditalAtual) return;
    container.innerHTML = sugestaoEditalAtual.materias.map((bloco, i) => `
        <div class="sugestao-materia-bloco">
            <div class="sugestao-materia-topo">
                <input type="text" class="sugestao-materia-nome" data-indice="${i}" value="${escaparHtml(bloco.materia || '')}" placeholder="Nome da matéria">
                <button type="button" class="btn-remover-materia-sugestao" onclick="removerBlocoMateriaSugestao(${i})" title="Remover matéria">🗑️</button>
            </div>
            <textarea class="sugestao-materia-topicos" data-indice="${i}" placeholder="Um tópico por linha. Linhas indentadas (com espaço/tab antes) viram subtópicos do tópico logo acima.">${escaparHtml(formatarTopicosParaTextarea(bloco.topicos))}</textarea>
        </div>
    `).join('');
}

function adicionarBlocoMateriaSugestao() {
    if (!sugestaoEditalAtual) return;
    sincronizarBlocosMateriaSugestao();
    sugestaoEditalAtual.materias.push({ materia: '', topicos: [] });
    renderizarBlocosMateriaSugestao();
}

function removerBlocoMateriaSugestao(indice) {
    if (!sugestaoEditalAtual) return;
    sincronizarBlocosMateriaSugestao();
    sugestaoEditalAtual.materias.splice(indice, 1);
    renderizarBlocosMateriaSugestao();
}

// Lê o que a pessoa editou nos campos de volta pro objeto sugestaoEditalAtual
// — chamado antes de adicionar/remover um bloco (pra não perder edição em
// andamento) e antes de confirmar a importação.
function sincronizarBlocosMateriaSugestao() {
    if (!sugestaoEditalAtual) return;
    document.querySelectorAll('.sugestao-materia-nome').forEach(input => {
        const i = Number(input.dataset.indice);
        if (sugestaoEditalAtual.materias[i]) sugestaoEditalAtual.materias[i].materia = input.value;
    });
    document.querySelectorAll('.sugestao-materia-topicos').forEach(textarea => {
        const i = Number(textarea.dataset.indice);
        if (sugestaoEditalAtual.materias[i]) {
            sugestaoEditalAtual.materias[i].topicos = lerTopicosDoTextarea(textarea.value);
        }
    });
}

async function confirmarImportacaoSugestaoEdital() {
    if (!sugestaoEditalAtual) return;
    sincronizarBlocosMateriaSugestao();

    const plano = document.getElementById('sugestao-plano-input').value.trim();
    if (!plano) return alert('Informe o nome do plano para importar.');

    const materiasValidas = sugestaoEditalAtual.materias
        .map(b => ({
            materia: (b.materia || '').trim(),
            topicos: (b.topicos || []).filter(t => (typeof t === 'string' ? t.trim() : (t.topico || '').trim()) !== '')
        }))
        .filter(b => b.materia !== '' && b.topicos.length > 0);

    if (materiasValidas.length === 0) return alert('Adicione ao menos uma matéria com tópicos antes de importar.');

    const dados = { formato: sugestaoEditalAtual.formato, nomeEdital: sugestaoEditalAtual.nomeEdital, materias: materiasValidas };

    const res = await fetch('/api/edital/importar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dados, plano })
    });
    const resultado = await res.json();

    if (!resultado.success) {
        alert(resultado.error || 'Não foi possível importar o edital.');
        return;
    }

    fecharModalSugestaoEdital();

    await carregarPlanos();
    planoAtual = resultado.plano;
    localStorage.setItem('edital_plano_atual', planoAtual);
    renderizarTabsPlanos();
    await carregarEdital();
    if (viewAtual === 'estudos') await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();

    alert(`Edital importado para "${resultado.plano}": ${resultado.criados} tópico(s) novo(s), ${resultado.vinculados} já existiam e foram vinculados.`);
}

// ==================================================================
// NAVEGAÇÃO ENTRE SEÇÕES (Resumo / Edital / Estudos)
// ==================================================================

async function trocarView(nome) {
    viewAtual = nome;
    leiCronSincronizar();   // sair da aba Leis tira o trecho "atual" do cronômetro de leitura
    document.getElementById('view-resumo').style.display = nome === 'resumo' ? 'block' : 'none';
    document.getElementById('view-edital').style.display = nome === 'edital' ? 'block' : 'none';
    document.getElementById('view-estudos').style.display = nome === 'estudos' ? 'block' : 'none';
    document.getElementById('view-flashcards').style.display = nome === 'flashcards' ? 'block' : 'none';
    document.getElementById('view-questoes').style.display = nome === 'questoes' ? 'block' : 'none';
    document.getElementById('view-leis').style.display = nome === 'leis' ? 'block' : 'none';
    document.getElementById('view-jogo').style.display = nome === 'jogo' ? 'block' : 'none';
    document.getElementById('view-estatisticas').style.display = nome === 'estatisticas' ? 'block' : 'none';
    document.getElementById('view-analise').style.display = nome === 'analise' ? 'block' : 'none';
    document.getElementById('view-conquistas').style.display = nome === 'conquistas' ? 'block' : 'none';
    document.getElementById('view-geral').style.display = nome === 'geral' ? 'block' : 'none';
    document.getElementById('tab-geral').classList.toggle('ativo', nome === 'geral');
    document.getElementById('view-sugestoes').style.display = nome === 'sugestoes' ? 'block' : 'none';
    document.getElementById('view-admin').style.display = nome === 'admin' ? 'block' : 'none';
    document.getElementById('view-configuracoes').style.display = nome === 'configuracoes' ? 'block' : 'none';
    document.getElementById('tab-sugestoes').classList.toggle('ativo', nome === 'sugestoes');
    document.getElementById('tab-admin').classList.toggle('ativo', nome === 'admin');
    document.getElementById('tab-resumo').classList.toggle('ativo', nome === 'resumo');
    document.getElementById('tab-edital').classList.toggle('ativo', nome === 'edital');
    document.getElementById('tab-estudos').classList.toggle('ativo', nome === 'estudos');
    document.getElementById('tab-flashcards').classList.toggle('ativo', nome === 'flashcards');
    document.getElementById('tab-questoes').classList.toggle('ativo', nome === 'questoes');
    document.getElementById('tab-leis').classList.toggle('ativo', nome === 'leis');
    document.getElementById('tab-jogo').classList.toggle('ativo', nome === 'jogo');
    document.getElementById('tab-estatisticas').classList.toggle('ativo', nome === 'estatisticas');
    document.getElementById('tab-analise').classList.toggle('ativo', nome === 'analise');
    document.getElementById('tab-conquistas').classList.toggle('ativo', nome === 'conquistas');
    document.getElementById('tab-configuracoes').classList.toggle('ativo', nome === 'configuracoes');

    // Cabeçalhos contextuais: mostram, bem visível no topo da aba, qual
    // plano/edital (Edital e Estudos) ou qual filtro (Jogo e Flashcards)
    // está em foco no momento.
    const cabecalhoPlanos = document.getElementById('cabecalho-planos-edital-estudos');
    const cabecalhoJogo = document.getElementById('cabecalho-filtro-jogo');
    const cabecalhoFlashcards = document.getElementById('cabecalho-filtro-flashcards');
    if (cabecalhoPlanos) cabecalhoPlanos.style.display = (nome === 'edital' || nome === 'estudos') ? 'flex' : 'none';
    if (cabecalhoJogo) cabecalhoJogo.style.display = nome === 'jogo' ? 'flex' : 'none';
    if (cabecalhoFlashcards) cabecalhoFlashcards.style.display = nome === 'flashcards' ? 'flex' : 'none';
    if (nome === 'edital' || nome === 'estudos') {
        renderizarTabsPlanos();
        atualizarCabecalhoPlanoAtual();
    }
    if (nome === 'jogo') renderizarFiltroJogo();

    if (nome === 'resumo') await carregarResumo();
    if (nome === 'estudos') await carregarPainelEstudos();
    if (nome === 'flashcards') await carregarFlashcards();
    if (nome === 'questoes') await carregarQuestoes();
    if (nome === 'leis') await carregarLeis();
    else leiEsconderBarra();
    if (nome === 'jogo') { mostrarSelecaoJogo(); await carregarPontuacaoJogo(); }
    if (nome === 'estatisticas') await carregarEstatisticas();
    if (nome === 'analise') await carregarAnaliseDesempenho();
    if (nome === 'conquistas') await abrirConquistas();
    if (nome === 'configuracoes') await abrirConfiguracoes();
    if (nome === 'geral') await abrirGeral();
    if (nome === 'sugestoes') await abrirSugestoes();
    if (nome === 'admin') await abrirAdmin();
    registrarUso(nome);
}

// Conta uma visita à aba (só o nome da aba, nunca conteúdo). Falha em silêncio:
// estatística nunca pode atrapalhar o estudo.
function registrarUso(pagina, abertura) {
    try {
        fetch('/api/uso/visita', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pagina, abertura: abertura === true })
        }).catch(() => {});
    } catch (err) { /* ignora */ }
}

// Atualiza o texto "Você está vendo: <plano>" do cabeçalho de Edital/Estudos.
function atualizarCabecalhoPlanoAtual() {
    const el = document.getElementById('cabecalho-plano-atual-nome');
    if (el) el.textContent = planoAtual || '—';
}

// Linha "Você × todos": taxa da própria pessoa (todas as tentativas dela) e
// taxa geral de acerto na 1ª tentativa, sempre dizendo em quantos respondentes
// ela se baseia (com poucos, o número é só uma pista).
function questoesHtmlEstatisticas(est) {
    if (!est) return '';
    const minha = est.minhasTentativas > 0 ? Math.round((est.meusAcertos / est.minhasTentativas) * 100) : null;
    const geral = est.respondentes > 0 ? Math.round((est.acertaramDePrimeira / est.respondentes) * 100) : null;
    const txtMinha = minha === null ? '—' : `${minha}% <small>(${est.meusAcertos} de ${est.minhasTentativas})</small>`;
    const txtGeral = geral === null ? '—' : `${geral}% <small>(${est.respondentes} ${est.respondentes === 1 ? 'respondente' : 'respondentes'})</small>`;
    return `
        <div class="questoes-stats">
            <div class="questoes-stat"><span class="questoes-stat-rotulo">Sua taxa de acerto</span><span class="questoes-stat-valor">${txtMinha}</span></div>
            <div class="questoes-stat"><span class="questoes-stat-rotulo">Acertam de 1ª (todos)</span><span class="questoes-stat-valor">${txtGeral}</span></div>
        </div>`;
}

// ==================================================================
// VIEW: QUESTÕES (banco de questões — por enquanto, Súmulas Vinculantes)
// O gabarito só chega do servidor DEPOIS que a pessoa marca a alternativa
// (rota /responder), então nada de resposta fica escondido no JS da página.
// ==================================================================

let questoesResumo = null;   // topicos devolvidos por /api/questoes/resumo
// area/ano/tipo/regiao são listas (a pessoa pode marcar mais de uma); sumula é única.
let questoesFiltro = { topico: 'sumulas-vinculantes', area: [], sumula: '', ano: [], tipo: [], regiao: [], modo: 'todas', ordem: 'aleatoria', limite: 10 };
let questoesDropAberto = null;    // qual lista suspensa de filtro está aberta (tipo, regiao, ano, area)
let questoesDropListenerOk = false;
let questoesContagemToken = 0;    // evita que uma contagem antiga sobrescreva a mais recente
let questoesSessao = null;   // sessão em andamento (ou resultado ainda aberto)

function questoesContainer() {
    return document.getElementById('questoes-conteudo');
}

function questoesFormatarTempo(segundos) {
    const s = Math.max(0, Math.round(segundos || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (m === 0) return `${r} s`;
    return r === 0 ? `${m} min` : `${m} min ${r} s`;
}

// Ao abrir a aba: se há uma sessão em andamento (a pessoa só trocou de aba),
// volta exatamente de onde parou; senão mostra a tela inicial com o progresso.
async function carregarQuestoes() {
    const el = questoesContainer();
    if (!el) return;
    if (questoesSessao) { renderizarQuestoesSessao(); return; }
    el.innerHTML = '<div class="questoes-vazio">Carregando…</div>';
    try {
        const res = await fetch('/api/questoes/resumo');
        const dados = await res.json();
        if (!res.ok || !dados.success) throw new Error(dados.error || 'Falha ao carregar');
        questoesResumo = dados.topicos || [];
    } catch (err) {
        console.error('Erro ao carregar questões:', err);
        el.innerHTML = '<div class="questoes-vazio">Não foi possível carregar as questões agora. Tente novamente em instantes.</div>';
        return;
    }
    renderizarQuestoesInicio();
}

function renderizarQuestoesInicio() {
    const el = questoesContainer();
    if (!el) return;
    if (!questoesDropListenerOk && document.addEventListener) {
        document.addEventListener('click', questoesFecharDropAoClicarFora);
        questoesDropListenerOk = true;
    }
    // Marcar uma opção redesenha a tela: guarda a rolagem da lista aberta pra ela não "pular".
    const painelAberto = el.querySelector ? el.querySelector('.questoes-drop.aberto .questoes-drop-painel') : null;
    const rolagem = painelAberto ? painelAberto.scrollTop : 0;
    const t = (questoesResumo || []).find(x => x.id === questoesFiltro.topico) || (questoesResumo || [])[0];
    if (!t) {
        el.innerHTML = '<div class="questoes-vazio">Ainda não há questões disponíveis.</div>';
        return;
    }
    questoesFiltro.topico = t.id;
    const ehSumulas = t.id === 'sumulas-vinculantes';
    const pct = t.total > 0 ? Math.round((t.respondidas / t.total) * 100) : 0;

    // Seletor de tópico (só aparece quando há mais de um)
    const topicosHtml = (questoesResumo || []).length > 1 ? `
        <div class="questoes-topicos">
            ${questoesResumo.map(x => `
                <button type="button" class="questoes-topico-chip ${x.id === t.id ? 'ativo' : ''}" onclick="questoesTrocarTopico('${escaparHtml(x.id)}')">
                    ${x.id === 'sumulas-vinculantes' ? '⚖️' : '🏛️'} ${escaparHtml(x.nome)}
                </button>`).join('')}
        </div>` : '';

    const areasHtml = t.areas.map(a => {
        const p = a.total > 0 ? Math.round((a.respondidas / a.total) * 100) : 0;
        return `
            <div class="questoes-area-linha">
                <span class="questoes-area-nome">${escaparHtml(a.nome)}</span>
                <span class="questoes-area-num">${a.respondidas}/${a.total}</span>
                <div class="questoes-progresso questoes-progresso-fino"><div class="questoes-progresso-barra" style="width:${p}%"></div></div>
            </div>`;
    }).join('');

    const opcao = (valor, atual, rotulo) => `<option value="${escaparHtml(valor)}" ${String(atual) === String(valor) ? 'selected' : ''}>${escaparHtml(rotulo)}</option>`;
    const f = questoesFiltro;

    // Lista suspensa de escolha múltipla (caixas de marcar). Fica aberta enquanto a pessoa
    // marca; fecha ao clicar fora. O valor de cada opção é resolvido pelo índice na lista do tópico.
    const opcaoDrop = (campo, idx, texto, marcado) =>
        `<label class="questoes-drop-opcao"><input type="checkbox" ${marcado ? 'checked' : ''} onchange="questoesAlternar('${campo}', ${idx})"><span>${escaparHtml(texto)}</span></label>`;
    const drop = (chave, titulo, resumo, painel, desabilitado) => `
        <div class="questoes-filtro questoes-drop ${questoesDropAberto === chave ? 'aberto' : ''}">
            <span>${escaparHtml(titulo)}</span>
            <button type="button" class="questoes-drop-btn" ${desabilitado ? 'disabled' : ''} onclick="questoesAbrirDrop('${chave}')">
                <span class="questoes-drop-valor">${escaparHtml(resumo)}</span><span class="questoes-drop-seta">▾</span>
            </button>
            <div class="questoes-drop-painel" data-drop="${chave}">${painel}</div>
        </div>`;
    const resumir = (marcados, todos) => marcados.length === 0 ? todos : (marcados.length <= 2 ? marcados.join(', ') : `${marcados.length} selecionados`);

    const dropArea = drop('area', ehSumulas ? 'Área' : 'Matéria',
        resumir(f.area, ehSumulas ? 'Todas as áreas' : 'Todas as matérias'),
        t.areas.map((x, i) => opcaoDrop('area', i, `${x.nome} (${x.total})`, f.area.includes(x.nome))).join(''));
    let gruposHtml = '';
    if (ehSumulas) {
        const sumulasVisiveis = t.sumulas.filter(s => !f.area.length || f.area.includes(s.area));
        const opcoesSumula = [opcao('', f.sumula, 'Todas as súmulas')]
            .concat(sumulasVisiveis.map(s => opcao(s.numero, f.sumula, `SV ${s.numero}`))).join('');
        gruposHtml = dropArea + `<label class="questoes-filtro"><span>Súmula</span>
            <select onchange="questoesAtualizarFiltro('sumula', this.value)">${opcoesSumula}</select></label>`;
    } else {
        // Cascata: Tribunal -> Região (só dos tribunais marcados) -> Ano -> Matéria.
        // Sem região marcada, entram todas as regiões do tribunal escolhido.
        const dropTipo = drop('tipo', 'Tribunal', resumir(f.tipo, 'Todos os tribunais'),
            (t.tipos || []).map((x, i) => opcaoDrop('tipo', i, `${x.nome} (${x.total})`, f.tipo.includes(x.nome))).join(''));
        const tiposVisiveis = f.tipo.length ? f.tipo : [...new Set((t.regioes || []).map(r => r.tipo))];
        let painelRegiao = '';
        (t.regioes || []).forEach((r, i) => {
            if (!tiposVisiveis.includes(r.tipo)) return;
            painelRegiao += opcaoDrop('regiao', i, `${r.tipo} ${r.valor} (${r.total})`, f.regiao.includes(`${r.tipo}:${r.valor}`));
        });
        const dropRegiao = drop('regiao', 'Região / estado',
            resumir(f.regiao.map(r => r.replace(':', ' ')), 'Todas as regiões'), painelRegiao, !painelRegiao);
        const dropAno = drop('ano', 'Ano da prova', resumir(f.ano.map(String), 'Todos os anos'),
            (t.anos || []).map((x, i) => opcaoDrop('ano', i, `${x.valor} (${x.total})`, f.ano.includes(x.valor))).join(''));
        gruposHtml = dropTipo + dropRegiao + dropAno + dropArea;
    }
    const temFiltro = f.area.length || f.ano.length || f.tipo.length || f.regiao.length || f.sumula;

    const aviso = ehSumulas
        ? 'São questões autorais no estilo FGV, feitas para treinar as súmulas — não são questões oficiais de provas.'
        : (t.id === 'provas-vunesp'
            ? 'Questões de provas da VUNESP (por ora, Escrevente Técnico Judiciário do TJ-SP: 2018, 2021 e 2025), lidas dos PDFs oficiais; o gabarito é o divulgado pela banca. Questões que dependem de texto-base, tabela ou figura ainda não entram aqui.'
            : 'Questões das provas da FCC para Analista Judiciário – Área Judiciária, lidas dos PDFs oficiais; o gabarito é o divulgado pela banca. Questões que dependem de texto-base, tabela ou figura ainda não entram aqui.');

    el.innerHTML = `
        <section class="painel-bloco">
            <div class="painel-bloco-header">
                <h2>📝 Questões</h2>
                <span class="painel-bloco-sub">Pratique e veja o gabarito comentado na hora</span>
            </div>
            ${topicosHtml}

            <div class="questoes-topico-card">
                <div class="questoes-topico-titulo">${ehSumulas ? '⚖️' : '🏛️'} ${escaparHtml(t.nome)}</div>
                <div class="questoes-topico-sub">${t.total} questões · ${t.respondidas} respondidas · ${t.acertando} acertando</div>
                <div class="questoes-progresso"><div class="questoes-progresso-barra" style="width:${pct}%"></div></div>
                <details class="questoes-detalhes" ${questoesAreasAbertas ? 'open' : ''} ontoggle="questoesLembrarAreas(this.open)">
                    <summary>${ehSumulas ? 'Ver progresso por área' : 'Ver progresso por matéria'} (${t.areas.length})</summary>
                    <div class="questoes-areas">${areasHtml}</div>
                </details>
            </div>

            <div class="questoes-filtros">
                ${gruposHtml}
                <label class="questoes-filtro"><span>Quais questões</span>
                    <select onchange="questoesAtualizarFiltro('modo', this.value)">
                        ${opcao('todas', questoesFiltro.modo, 'Todas')}
                        ${opcao('novas', questoesFiltro.modo, 'Ainda não respondidas')}
                        ${opcao('erradas', questoesFiltro.modo, 'Que eu errei')}
                    </select></label>
                <label class="questoes-filtro"><span>Ordem</span>
                    <select onchange="questoesAtualizarFiltro('ordem', this.value)">
                        ${opcao('aleatoria', questoesFiltro.ordem, 'Aleatória')}
                        ${opcao('sequencial', questoesFiltro.ordem, ehSumulas ? 'Em sequência (SV 1, 2, 3…)' : 'Em sequência (ano e tribunal)')}
                    </select></label>
                <label class="questoes-filtro"><span>Quantidade</span>
                    <select onchange="questoesAtualizarFiltro('limite', this.value)">
                        ${[5, 10, 20, 50].map(n => opcao(n, questoesFiltro.limite, n + ' questões')).join('')}
                    </select></label>
            </div>

            <div class="questoes-contagem-linha">
                <span id="questoes-contagem">Contando questões…</span>
                ${temFiltro ? '<button type="button" class="link-botao" onclick="questoesLimparFiltros()">Limpar filtros</button>' : ''}
            </div>
            <button type="button" class="questoes-btn-comecar" onclick="iniciarSessaoQuestoes()">▶ Começar</button>
            <p class="questoes-aviso">${escaparHtml(aviso)}</p>
        </section>`;
    if (rolagem && el.querySelector) {
        const novoPainel = el.querySelector('.questoes-drop.aberto .questoes-drop-painel');
        if (novoPainel) novoPainel.scrollTop = rolagem;
    }
    questoesAtualizarContagem();
}

// Lembra se a lista por matéria estava aberta, pra não fechar sozinha ao mudar um filtro.
let questoesAreasAbertas = false;
function questoesLembrarAreas(aberto) { questoesAreasAbertas = !!aberto; }

// Trocar de tópico zera os filtros específicos (um órgão/súmula de um não existe no outro).
function questoesTrocarTopico(id) {
    questoesFiltro = { ...questoesFiltro, topico: id, area: [], sumula: '', ano: [], tipo: [], regiao: [] };
    renderizarQuestoesInicio();
}

// Filtros de escolha única (súmula, quais questões, ordem, quantidade).
function questoesAtualizarFiltro(campo, valor) {
    if (campo === 'limite') questoesFiltro.limite = parseInt(valor, 10) || 10;
    else questoesFiltro[campo] = valor;
    renderizarQuestoesInicio();
}

// Marca/desmarca um chip dos filtros de escolha múltipla. O valor vem da lista do tópico atual.
function questoesAlternar(campo, idx) {
    const t = (questoesResumo || []).find(x => x.id === questoesFiltro.topico);
    if (!t) return;
    let valor;
    if (campo === 'area') valor = t.areas[idx] && t.areas[idx].nome;
    else if (campo === 'ano') valor = t.anos[idx] && t.anos[idx].valor;
    else if (campo === 'tipo') valor = t.tipos[idx] && t.tipos[idx].nome;
    else if (campo === 'regiao') valor = t.regioes[idx] && `${t.regioes[idx].tipo}:${t.regioes[idx].valor}`;
    if (valor === undefined || valor === null) return;
    const lista = questoesFiltro[campo];
    const pos = lista.indexOf(valor);
    if (pos >= 0) lista.splice(pos, 1); else lista.push(valor);
    if (campo === 'tipo') {
        // Desmarcou um tipo: as regiões dele deixam de valer.
        questoesFiltro.regiao = questoesFiltro.regiao.filter(r => !questoesFiltro.tipo.length || questoesFiltro.tipo.includes(r.split(':')[0]));
    }
    if (campo === 'area' && t.sumulas) {
        const s = t.sumulas.find(x => String(x.numero) === String(questoesFiltro.sumula));
        if (s && lista.length && !lista.includes(s.area)) questoesFiltro.sumula = '';
    }
    renderizarQuestoesInicio();
}

function questoesAbrirDrop(chave) {
    questoesDropAberto = questoesDropAberto === chave ? null : chave;
    renderizarQuestoesInicio();
}
// Clicar fora de uma lista suspensa aberta fecha ela.
function questoesFecharDropAoClicarFora(e) {
    if (!questoesDropAberto) return;
    if (e.target && e.target.closest && e.target.closest('.questoes-drop')) return;
    questoesDropAberto = null;
    if (document.getElementById('questoes-contagem')) renderizarQuestoesInicio();
}

function questoesLimparFiltros() {
    questoesFiltro = { ...questoesFiltro, area: [], sumula: '', ano: [], tipo: [], regiao: [] };
    renderizarQuestoesInicio();
}

// Parâmetros de filtro compartilhados pela contagem e pela busca das questões.
function questoesParametros() {
    const f = questoesFiltro;
    const p = new URLSearchParams({ topico: f.topico, modo: f.modo });
    if (f.area.length) p.set('area', f.area.join(','));
    if (f.sumula) p.set('sumula', f.sumula);
    if (f.ano.length) p.set('ano', f.ano.join(','));
    if (f.tipo.length) p.set('tipo', f.tipo.join(','));
    if (f.regiao.length) p.set('regiao', f.regiao.join(','));
    return p;
}

// "N questões com esses filtros" — atualiza sem redesenhar a tela.
async function questoesAtualizarContagem() {
    const token = ++questoesContagemToken;
    try {
        const res = await fetch('/api/questoes/contagem?' + questoesParametros().toString());
        const dados = await res.json();
        if (token !== questoesContagemToken || !dados.success) return;
        const el = document.getElementById('questoes-contagem');
        if (el) el.textContent = dados.total === 1 ? '1 questão com esses filtros' : `${dados.total} questões com esses filtros`;
    } catch (err) {
        const el = document.getElementById('questoes-contagem');
        if (el && token === questoesContagemToken) el.textContent = '';
    }
}

async function iniciarSessaoQuestoes(listaPronta) {
    let lista = listaPronta;
    if (!lista) {
        const params = questoesParametros();
        params.set('ordem', questoesFiltro.ordem);
        params.set('limite', String(questoesFiltro.limite));
        try {
            const res = await fetch('/api/questoes?' + params.toString());
            const dados = await res.json();
            if (!res.ok || !dados.success) throw new Error(dados.error || 'Falha');
            lista = dados.questoes || [];
        } catch (err) {
            console.error('Erro ao buscar questões:', err);
            return alert('Não foi possível buscar as questões agora. Tente novamente.');
        }
    }
    if (lista.length === 0) {
        return alert(questoesFiltro.modo === 'erradas'
            ? 'Você ainda não tem questões erradas nesse filtro. Bom sinal! 🎉'
            : 'Nenhuma questão encontrada com esses filtros.');
    }
    questoesSessao = {
        lista, indice: 0, resultados: [], segundosAtivos: 0, inicioQuestao: Date.now(),
        registrada: false, finalizada: false, respondendo: false, selecionada: null, iniciadaEm: new Date()
    };
    renderizarQuestoesSessao();
}

function renderizarQuestoesSessao() {
    if (!questoesSessao) return;
    if (questoesSessao.finalizada) renderizarQuestoesFinal();
    else renderizarQuestaoAtual();
}

function questoesRotuloGabarito(q, letra) {
    if (q.tipo === 'certo_errado') return letra === 'C' ? 'Certo' : 'Errado';
    return `${letra}) ${q.alternativas[letra] || ''}`;
}

function renderizarQuestaoAtual() {
    const el = questoesContainer();
    const s = questoesSessao;
    if (!el || !s) return;
    const q = s.lista[s.indice];
    const r = s.resultados[s.indice] || null;

    const letras = q.tipo === 'certo_errado'
        ? [['C', 'Certo'], ['E', 'Errado']]
        : Object.keys(q.alternativas).sort().map(l => [l, q.alternativas[l]]);

    const altsHtml = letras.map(([letra, texto]) => {
        let classe = '';
        let expl = '';
        if (r) {
            if (letra === r.retorno.gabarito) classe = 'questoes-alt-certa';
            else if (letra === r.resposta) classe = 'questoes-alt-errada';
            if (r.retorno.explicacoes && r.retorno.explicacoes[letra]) {
                expl = `<span class="questoes-alt-expl">${escaparHtml(r.retorno.explicacoes[letra])}</span>`;
            }
        }
        if (!r && s.selecionada === letra) classe = 'questoes-alt-selecionada';
        return `
            <button type="button" class="questoes-alt ${classe}" ${r ? 'disabled' : ''} onclick="questoesSelecionar('${letra}')">
                <span class="questoes-alt-letra">${escaparHtml(letra)}</span>
                <span class="questoes-alt-texto">${escaparHtml(texto)}${expl}</span>
            </button>`;
    }).join('');

    // Antes de responder: só marca a alternativa; a resposta só vale ao confirmar.
    let retornoHtml = '';
    if (!r) {
        retornoHtml = `
            <button type="button" class="questoes-btn-proxima" ${s.selecionada ? '' : 'disabled'} onclick="questoesConfirmar()">
                ${s.selecionada ? 'Confirmar resposta' : 'Escolha uma alternativa'}
            </button>`;
    }
    if (r) {
        const ret = r.retorno;
        retornoHtml = `
            <div class="questoes-feedback ${ret.acertou ? 'questoes-feedback-ok' : 'questoes-feedback-erro'}">
                <strong>${ret.acertou ? '✅ Você acertou!' : '❌ Você errou.'}</strong>
                ${ret.acertou ? '' : `Resposta certa: ${escaparHtml(q.tipo === 'certo_errado' ? (ret.gabarito === 'C' ? 'Certo' : 'Errado') : ret.gabarito)}.`}
                ${ret.explicacao ? `<div class="questoes-feedback-texto">${escaparHtml(ret.explicacao)}</div>` : ''}
            </div>
            ${questoesHtmlEstatisticas(ret.estatisticas)}
            ${ret.sumulaNumero !== undefined && ret.sumulaNumero !== null ? `
            <div class="questoes-sumula">
                <div class="questoes-sumula-titulo">📌 Súmula Vinculante nº ${escaparHtml(ret.sumulaNumero)}</div>
                <div>${escaparHtml(ret.sumulaTexto)}</div>
                <div class="questoes-crianca"><strong>Em palavras de criança:</strong> ${escaparHtml(ret.palavrasDeCrianca)}</div>
            </div>` : `
            <div class="questoes-sumula">
                Gabarito conforme divulgado pela banca (${escaparHtml(ret.origem || 'FCC')}).
                ${ret.gabaritoPreliminar ? '<strong>Atenção:</strong> este é o gabarito preliminar — pode ter sido alterado ou a questão anulada depois.' : ''}
            </div>`}
            <button type="button" class="questoes-btn-proxima" onclick="questoesProxima()">
                ${s.indice < s.lista.length - 1 ? 'Próxima →' : 'Ver resultado'}
            </button>`;
    }

    const feitas = s.resultados.filter(Boolean).length;
    const pct = Math.round((feitas / s.lista.length) * 100);
    el.innerHTML = `
        <section class="painel-bloco">
            <div class="questoes-topo">
                <button type="button" class="btn-secundario" onclick="questoesEncerrar()">← Encerrar</button>
                <span class="questoes-contador">Questão ${s.indice + 1} de ${s.lista.length}</span>
            </div>
            <div class="questoes-progresso"><div class="questoes-progresso-barra" style="width:${pct}%"></div></div>
            <div class="questoes-cartao">
                <div class="questoes-meta">
                    <span>${escaparHtml(q.rotulo || '')} · ${escaparHtml(q.area)}</span>
                    <span class="questoes-selo">${escaparHtml(q.origem || 'Questão autoral')}</span>
                </div>
                <p class="questoes-enunciado">${escaparHtml(q.enunciado)}</p>
                <div class="questoes-alternativas">${altsHtml}</div>
                ${retornoHtml}
            </div>
        </section>`;
    if (r) el.scrollIntoView({ block: 'start' });
}

function questoesSelecionar(letra) {
    const s = questoesSessao;
    if (!s || s.respondendo || s.resultados[s.indice]) return;
    s.selecionada = letra;
    renderizarQuestaoAtual();
}

async function questoesConfirmar() {
    const s = questoesSessao;
    if (!s || s.respondendo || s.resultados[s.indice] || !s.selecionada) return;
    const letra = s.selecionada;
    s.respondendo = true;
    const q = s.lista[s.indice];
    try {
        const res = await fetch(`/api/questoes/${encodeURIComponent(q.chave)}/responder`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ resposta: letra })
        });
        const dados = await res.json();
        if (!res.ok || !dados.success) throw new Error(dados.error || 'Falha ao responder');
        // Limite de 5 min por questão: quem deixou a aba aberta e foi almoçar não infla o tempo de estudo.
        s.segundosAtivos += Math.min(Math.round((Date.now() - s.inicioQuestao) / 1000), 300);
        s.resultados[s.indice] = { chave: q.chave, resposta: letra, acertou: dados.acertou, retorno: dados };
    } catch (err) {
        console.error('Erro ao responder questão:', err);
        alert('Não foi possível salvar sua resposta. Confira a conexão e tente de novo.');
    } finally {
        s.respondendo = false;
    }
    renderizarQuestaoAtual();
}

function questoesProxima() {
    const s = questoesSessao;
    if (!s) return;
    s.selecionada = null;
    s.inicioQuestao = Date.now();
    if (s.indice < s.lista.length - 1) s.indice++;
    else s.finalizada = true;
    renderizarQuestoesSessao();
}

// "Encerrar": fecha a sessão com o que já foi respondido (ou descarta, se nada foi).
function questoesEncerrar() {
    const s = questoesSessao;
    if (!s) return;
    if (s.resultados.filter(Boolean).length === 0) { voltarInicioQuestoes(); return; }
    s.finalizada = true;
    renderizarQuestoesSessao();
}

function renderizarQuestoesFinal() {
    const el = questoesContainer();
    const s = questoesSessao;
    if (!el || !s) return;
    const feitas = s.resultados.filter(Boolean);
    const acertos = feitas.filter(r => r.acertou).length;
    const erros = feitas.length - acertos;
    const pct = feitas.length > 0 ? Math.round((acertos / feitas.length) * 100) : 0;
    const chips = s.lista.map((q, i) => {
        const r = s.resultados[i];
        const cls = !r ? 'questoes-chip-pulada' : (r.acertou ? 'questoes-chip-ok' : 'questoes-chip-erro');
        return `<span class="questoes-chip ${cls}" title="${escaparHtml(q.rotulo || '')}">${escaparHtml(q.rotuloCurto || q.numero)}</span>`;
    }).join('');

    el.innerHTML = `
        <section class="painel-bloco">
            <div class="painel-bloco-header"><h2>🏁 Resultado</h2></div>
            <div class="questoes-cartao questoes-resultado">
                <div class="questoes-resultado-pct">${pct}%</div>
                <div class="questoes-resultado-linha">${acertos} acerto(s) · ${erros} erro(s) · ${feitas.length} de ${s.lista.length} respondidas</div>
                <div class="questoes-resultado-linha">Tempo: ${questoesFormatarTempo(s.segundosAtivos)}</div>
                <div class="questoes-chips">${chips}</div>
                <div class="questoes-acoes">
                    <button type="button" onclick="abrirModalRegistrarQuestoes()" ${s.registrada ? 'disabled' : ''}>
                        ${s.registrada ? '✔ Registrado nos seus estudos' : '📝 Registrar nos meus estudos'}
                    </button>
                    ${erros > 0 ? '<button type="button" class="btn-secundario" onclick="questoesRefazerErradas()">🔁 Refazer as que errei</button>' : ''}
                    <button type="button" class="btn-secundario" onclick="voltarInicioQuestoes()">← Voltar ao início</button>
                </div>
            </div>
        </section>`;
}

function questoesRefazerErradas() {
    const s = questoesSessao;
    if (!s) return;
    const erradas = s.lista.filter((q, i) => s.resultados[i] && !s.resultados[i].acertou);
    questoesSessao = null;
    iniciarSessaoQuestoes(erradas);
}

function voltarInicioQuestoes() {
    questoesSessao = null;
    carregarQuestoes();
}

// Lança a sessão em "Estudos" como um "Exercício" (acertos/erros + tempo), pelo
// mesmo caminho das sessões normais — então Estatísticas, Resumo e Análise já
// enxergam. Fica sem tópico do edital vinculado de propósito: assim a sessão
// aparece no histórico do plano aberto no momento (um tópico solto, sem
// vínculo com o edital, faria a sessão sumir das listas por plano).
// Tempo de cronômetro "à parte" que o aluno pode querer aproveitar: no modo
// Pomodoro conta só o foco; no livre, o tempo corrido. Zero = nada rodando.
function questoesTempoCronometroSeg() {
    if (cronometroEstado.status === 'parado') return 0;
    const ms = obterModoCronometro() === 'pomodoro' ? calcularFocoTotalPomodoroMs() : calcularElapsedMs();
    return Math.floor(ms / 1000);
}

// Abre o modal de registro. Não grava nada: o aluno escolhe o edital e o
// tempo, e decide se o cronômetro em andamento entra na conta (e se encerra).
function abrirModalRegistrarQuestoes() {
    const s = questoesSessao;
    if (!s || s.registrada) return;
    const feitas = s.resultados.filter(Boolean);
    if (feitas.length === 0) return;
    const acertos = feitas.filter(r => r.acertou).length;
    document.getElementById('registrar-questoes-resumo').textContent =
        `${acertos} acerto(s) · ${feitas.length - acertos} erro(s) · ${feitas.length} questão(ões)`;

    // Nunca "Todos os planos": a sessão precisa pertencer a um edital.
    const sel = document.getElementById('registrar-questoes-plano');
    sel.innerHTML = planosDisponiveis.map(p => `<option value="${escaparHtml(p.nome)}">${escaparHtml(p.nome)}</option>`).join('');
    if (planoAtual && planosDisponiveis.some(p => p.nome === planoAtual)) sel.value = planoAtual;

    questoesPreencherTempoModal(Math.max(60, s.segundosAtivos));
    const cron = questoesTempoCronometroSeg();
    const bloco = document.getElementById('registrar-questoes-cronometro');
    bloco.style.display = cron > 0 ? '' : 'none';
    document.getElementById('registrar-questoes-cron-tempo').textContent = formatarHMS(cron * 1000);
    document.getElementById('registrar-questoes-cron-manter').checked = true;
    document.getElementById('registrar-questoes-overlay').style.display = 'flex';
}

function questoesPreencherTempoModal(segundos) {
    const minTotal = Math.max(1, Math.round(segundos / 60));
    document.getElementById('registrar-questoes-horas').value = Math.floor(minTotal / 60);
    document.getElementById('registrar-questoes-minutos').value = minTotal % 60;
}

function fecharModalRegistrarQuestoes() {
    document.getElementById('registrar-questoes-overlay').style.display = 'none';
}

// Escolher "usar o tempo do cronômetro" preenche os campos (editáveis);
// voltar para "manter" não mexe no que a pessoa digitou.
function questoesCronometroOpcaoMudou() {
    const usar = document.getElementById('registrar-questoes-cron-usar').checked;
    if (usar) questoesPreencherTempoModal(questoesTempoCronometroSeg());
}

async function confirmarRegistroQuestoes() {
    const s = questoesSessao;
    if (!s || s.registrada) return;
    const feitas = s.resultados.filter(Boolean);
    if (feitas.length === 0) return;
    const plano = document.getElementById('registrar-questoes-plano').value;
    if (!plano) return alert('Escolha o edital em que esta sessão será registrada.');
    const horas = Math.max(0, parseInt(document.getElementById('registrar-questoes-horas').value, 10) || 0);
    const minutos = Math.max(0, parseInt(document.getElementById('registrar-questoes-minutos').value, 10) || 0);
    const duracaoSegundos = (horas * 60 + minutos) * 60;
    if (duracaoSegundos <= 0) return alert('Informe quanto tempo você gastou (pelo menos 1 minuto).');

    if (tiposEstudoDisponiveis.length === 0) await carregarTiposEstudo();
    const tipo = tiposEstudoDisponiveis.find(t => t.nome === 'Exercício')
        || tiposEstudoDisponiveis.find(t => t.campoExtra === 'questoes');
    if (!tipo) {
        return alert('Não encontrei um tipo de estudo com contagem de questões (como "Exercício"). Crie um nas configurações de tipos de estudo e tente de novo.');
    }

    const acertos = feitas.filter(r => r.acertou).length;
    const erros = feitas.length - acertos;
    const fim = new Date();
    const inicio = new Date(fim.getTime() - duracaoSegundos * 1000);
    const areas = [...new Set(s.lista.map(q => q.area))];
    const t = (questoesResumo || []).find(x => x.id === questoesFiltro.topico);
    const encerrarCron = !document.getElementById('registrar-questoes-cronometro').style.display
        && document.getElementById('registrar-questoes-cron-usar').checked;

    const btn = document.getElementById('registrar-questoes-confirmar');
    btn.disabled = true;
    try {
        const res = await fetch('/api/sessoes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                inicio: inicio.toISOString(),
                fim: fim.toISOString(),
                duracaoSegundos,
                plano,
                tipoEstudoId: tipo._id,
                tipoEstudoNome: tipo.nome,
                topicos: [],
                acertos,
                erros,
                paginasLidas: null,
                observacoes: `Banco de questões — ${t ? t.nome : 'Questões'} (${feitas.length} questões; ${areas.join(', ')})`,
                revisao: { agendada: false, dias: null }
            })
        });
        const dados = await res.json();
        if (!res.ok || !dados.success) throw new Error(dados.error || 'Falha ao registrar');
    } catch (err) {
        console.error('Erro ao registrar sessão de questões:', err);
        btn.disabled = false;
        return alert('Não foi possível registrar nos seus estudos agora. Tente de novo.');
    }
    btn.disabled = false;
    s.registrada = true;
    // Só encerra o cronômetro se a pessoa pediu explicitamente.
    if (encerrarCron) resetarCronometro();
    fecharModalRegistrarQuestoes();
    try { await atualizarStreak(); } catch (err) { /* não impede o registro */ }
    renderizarQuestoesFinal();
}

// ==================================================================
// VIEW: LEIS (texto da lei + grifo marca-texto + anotações por artigo)
// ==================================================================
// O texto vem de GET /api/leis/:lei (compartilhado, atualizado pelo servidor a
// partir do Planalto). Os grifos e notas do aluno vêm de /api/leis/:lei/meus.
// Cada dispositivo é renderizado como <p data-id> com um <span class="lei-txt">
// que contém SÓ o texto da lei: os deslocamentos (ini/fim) do grifo são
// calculados em cima desse span, então nada mais pode entrar dentro dele.

let leisLista = [];
let leiAberta = null;                 // id da lei aberta (ex.: 'cf')
let leiDados = null;                  // { lei, itens }
let leiIdx = null;                    // índices derivados dos itens
let leiMeus = { grifos: [], notas: [], alteracoes: {} };
let leiLeituras = new Map();          // blocoId -> { lidoEm, vezes } (capítulos marcados como lidos)
let leiBlocosAbertos = new Set();      // (legado: a leitura agora é por trecho; fica só para não quebrar quem ainda cita)
let leiTrechoAberto = null;           // id do trecho em leitura (null = lista de trechos da lei)
let leiParei = null;                  // { artId, em }: onde a pessoa parou nesta lei
let leiResumoLidos = {};              // lei -> quantos trechos lidos (tela inicial)
let leiMateriasAbertas = new Set(['Direito Constitucional']);
let leiTotaisBuscando = false;
let leiFiltroMarc = null;             // marcador (1-8) cujas marcações estão sendo listadas
let leiLimparAberto = false;          // painel "Limpar..." aberto
let leiCapsAbertos = new Set();       // capítulos expandidos na lista de trechos (começam todos minimizados)
let leiAnotAbertas = new Set();       // artigos com o painel "Anotações" expandido
let leiBusca = '';
let leiPrefs = { corrido: false, marcadores: null, revogados: true, notasLeg: false, soMeus: false, fita: true, rapida: null, semMenuNativo: true, fonte: 15 };
let leiBuscaTimer = null;
let leiSelTimer = null;
let leiSelecaoPendente = null;        // [{dispId, ini, fim}] da seleção atual
let leiOuvindoSelecao = false;

function leiLerPrefs() {
    try {
        const salvo = JSON.parse(localStorage.getItem('leis_prefs') || '{}');
        leiPrefs = { revogados: true, notasLeg: !!salvo.notasLeg, soMeus: false, fita: salvo.fita !== false, rapida: Array.isArray(salvo.rapida) ? salvo.rapida : null, semMenuNativo: salvo.semMenuNativo !== false, fonte: Math.min(30, Math.max(12, Number(salvo.fonte) || 15)), corrido: !!salvo.corrido, marcadores: leiLimparMarcadores(salvo.marcadores) };
    } catch (err) { /* sem storage: fica no padrão */ }
}
function leiSalvarPrefs() {
    try { localStorage.setItem('leis_prefs', JSON.stringify({ revogados: leiPrefs.revogados, notasLeg: leiPrefs.notasLeg, fita: leiPrefs.fita, rapida: leiPrefs.rapida, semMenuNativo: leiPrefs.semMenuNativo, fonte: leiPrefs.fonte, corrido: leiPrefs.corrido, marcadores: leiPrefs.marcadores })); } catch (err) { /* ignora */ }
}

async function carregarLeis() {
    const el = document.getElementById('leis-conteudo');
    leiLerPrefs();
    if (!leiOuvindoSelecao) {
        document.addEventListener('selectionchange', leiAoMudarSelecao);
        window.addEventListener('scroll', leiReposicionar, { passive: true });
        window.addEventListener('resize', leiReposicionar);
        // Menu nativo do aparelho (copiar, pesquisar...) ao segurar o texto: some, para só aparecer o nosso.
        // Opção desligável, porque em alguns navegadores isso pode atrapalhar a seleção.
        document.addEventListener('contextmenu', (e) => {
            if (viewAtual === 'leis' && e.target && e.target.closest && e.target.closest('#lei-leitura') && !e.target.closest('.lei-nota-editor')) e.preventDefault();
        });
        // Tocou fora da barra / do balão / da faixa de ferramentas / de um grifo: fecha o editor (senão ficava para sempre).
        // Não fecha enquanto a pessoa escreve um comentário ou personaliza a barra.
        document.addEventListener('pointerdown', (e) => {
            if (viewAtual !== 'leis' || !leiBarraVisivel() || leiNotaModo || leiBarraModo === 'config') return;
            const t = e.target;
            if (t && t.closest && t.closest('#lei-barra, #lei-balao, #lei-fita, .lei-grifo')) return;
            leiEsconderBarra();
        });
        // Mouse em cima de um trecho com anotação mostra o balão (sem precisar clicar); clicar também funciona.
        document.addEventListener('mouseover', (e) => {
            if (viewAtual !== 'leis' || !e.target || !e.target.closest) return;
            if (window.getSelection && !window.getSelection().isCollapsed) return;
            const mk = e.target.closest('.lei-grifo-nota, .lei-grifo-notam');
            if (!mk) return;
            const topo = leiGrifoPorId(mk.dataset.gid);
            if (!topo) return;
            const gs = leiMeus.grifos.filter(g => (g.nota || g.notaM) && !g.orfao && g.dispId === topo.dispId && g.ini < topo.fim && g.fim > topo.ini);
            const r = mk.getBoundingClientRect();
            leiMostrarBalao(gs.length ? gs : [topo], { left: r.left, top: r.top, bottom: r.bottom });
        });
        document.addEventListener('mouseout', (e) => {
            if (!leiBalaoHover || !e.target || !e.target.closest || !e.target.closest('.lei-grifo-nota, .lei-grifo-notam')) return;
            const para = e.relatedTarget;
            if (para && para.closest && para.closest('#lei-balao, .lei-grifo-nota, .lei-grifo-notam')) return;
            clearTimeout(leiBalaoTimer);
            leiBalaoTimer = setTimeout(leiEsconderBalao, 250);
        });
        leiOuvindoSelecao = true;
    }
    el.innerHTML = '<p class="questoes-vazio">Carregando leis...</p>';
    try {
        const res = await fetch('/api/leis');
        const dados = await res.json();
        if (!res.ok || !dados.success) throw new Error(dados.error || 'Falha');
        leisLista = dados.leis;
        try {
            const rr = await fetch('/api/leis/leituras/resumo');
            const dr = await rr.json();
            leiResumoLidos = (rr.ok && dr.success && dr.lidos) || {};
        } catch (err) { leiResumoLidos = {}; }
    } catch (err) {
        el.innerHTML = '<p class="questoes-vazio">Não foi possível carregar as leis agora. Tente de novo em instantes.</p>';
        return;
    }
    if (leiAberta) return leiAbrir(leiAberta);
    renderizarLeisInicio();
    leiCalcularTotaisFaltantes();
}

// Leis agrupadas por matéria (acordeão), cada uma com a barrinha de quanto já foi lido.
const LEI_MATERIAS = [
    // As leis esparsas ficam logo abaixo da CF, na ordem em que a aluna pediu.
    { nome: 'Direito Constitucional', ids: ['cf', 'l11417', 'l12016', 'l13300', 'l4717', 'l7347', 'l9507', 'l9868', 'l9882'] },
    { nome: 'Direito Administrativo', ids: ['l14133', 'l8429', 'l8112', 'l8987', 'l9637', 'l11079', 'l13019', 'l13460', 'l9784', 'l13709', 'l12527', 'l13869'] },
    { nome: 'Direito Penal', ids: ['cp'] },
    { nome: 'Direito Civil', ids: ['cc', 'lindb'] },
    { nome: 'Direito Processual Civil', ids: ['cpc', 'l13140', 'l9099'] },
    { nome: 'Direito e Processo do Trabalho', ids: ['clt', 'lc150', 'l14457', 'l12506', 'l12023', 'l11419', 'l10101', 'l9029', 'l8036', 'l7783', 'l6019', 'l4090', 'l605'] }
];

// Total de trechos de cada lei: só dá para saber depois de dividir o texto, então guarda no aparelho
// (vale enquanto o nº de artigos da lei for o mesmo) e calcula uma vez em segundo plano.
function leiLerTotais() { try { return JSON.parse(localStorage.getItem('leis_totais') || '{}') || {}; } catch (err) { return {}; } }
function leiSalvarTotal(id, chave, n) {
    try { const t = leiLerTotais(); t[id] = { k: chave, n }; localStorage.setItem('leis_totais', JSON.stringify(t)); } catch (err) { /* sem armazenamento: só não guarda */ }
}
function leiTotalDe(l) { const t = leiLerTotais()[l.id]; return t && t.k === l.totalArtigos ? t.n : 0; }

async function leiCalcularTotaisFaltantes() {
    if (leiTotaisBuscando) return;
    const faltam = leisLista.filter(l => l.disponivel && !leiTotalDe(l));
    if (!faltam.length) return;
    leiTotaisBuscando = true;
    try {
        for (const l of faltam) {
            try {
                const r = await fetch(`/api/leis/${encodeURIComponent(l.id)}`);
                const d = await r.json();
                if (r.ok && d.success) leiSalvarTotal(l.id, l.totalArtigos, leiCalcTrechos(d.itens).trechos.length);
            } catch (err) { /* tenta de novo na próxima visita */ }
            if (viewAtual !== 'leis' || leiAberta) break;
            renderizarLeisInicio();
        }
    } finally { leiTotaisBuscando = false; }
}

function leiAlternarMateria(nome) {
    if (leiMateriasAbertas.has(nome)) leiMateriasAbertas.delete(nome); else leiMateriasAbertas.add(nome);
    renderizarLeisInicio();
}

function leiHtmlLinhaLei(l) {
    const total = leiTotalDe(l);
    const lidos = Math.min(Number(leiResumoLidos[l.id]) || 0, total || Infinity);
    const pct = total ? Math.round(100 * lidos / total) : 0;
    const prog = total
        ? `<div class="lei-mini-prog"><div class="lei-mini-barra" style="width:${pct}%"></div></div><div class="lei-lei-sub">${lidos} de ${total} trechos lidos · ${pct}%</div>`
        : `<div class="lei-lei-sub">${l.disponivel ? `${Number(l.totalArtigos)} artigos${lidos ? ` · ${lidos} trecho(s) lido(s)` : ''}` : 'Texto ainda sendo carregado — tente de novo em instantes.'}</div>`;
    return `<button type="button" class="lei-lei-linha" data-lei="${escaparHtml(l.id)}" onclick="leiAbrir(this.dataset.lei)" ${l.disponivel ? '' : 'disabled'}>
        <span class="lei-lei-nome">${escaparHtml(l.nome)}</span>${prog}<span class="lei-lei-seta">›</span></button>`;
}

function renderizarLeisInicio() {
    const el = document.getElementById('leis-conteudo');
    leiEsconderBarra();
    const usadas = new Set();
    const grupos = LEI_MATERIAS.map(m => ({ nome: m.nome, leis: m.ids.map(id => leisLista.find(l => l.id === id)).filter(Boolean) }));
    grupos.forEach(g => g.leis.forEach(l => usadas.add(l.id)));
    const outras = leisLista.filter(l => !usadas.has(l.id));
    if (outras.length) grupos.push({ nome: 'Outras leis', leis: outras });
    el.innerHTML = `
        <section class="painel-bloco">
            <div class="painel-bloco-header"><h2>📖 Legislações disponíveis</h2></div>
            <p class="questoes-topico-sub">Leia o texto atualizado por trechos, grife como num marca-texto, anote e marque o que já leu.</p>
            ${grupos.filter(g => g.leis.length).map(g => {
                const aberta = leiMateriasAbertas.has(g.nome);
                return `<div class="lei-materia${aberta ? ' aberta' : ''}">
                    <button type="button" class="lei-materia-cab" data-materia="${escaparHtml(g.nome)}" aria-expanded="${aberta}" onclick="leiAlternarMateria(this.dataset.materia)"><span>${escaparHtml(g.nome)}</span><span class="lei-seta">${aberta ? '▴' : '▾'}</span></button>
                    ${aberta ? `<div class="lei-materia-corpo">${g.leis.map(leiHtmlLinhaLei).join('')}</div>` : ''}
                </div>`;
            }).join('')}
        </section>`;
}

function leiFormatarData(valor) {
    if (!valor) return '—';
    const d = new Date(valor);
    return isNaN(d) ? '—' : d.toLocaleDateString('pt-BR');
}

async function leiAbrir(id) {
    const el = document.getElementById('leis-conteudo');
    el.innerHTML = '<p class="questoes-vazio">Carregando o texto...</p>';
    try {
        const [r1, r2] = await Promise.all([fetch(`/api/leis/${encodeURIComponent(id)}`), fetch(`/api/leis/${encodeURIComponent(id)}/meus`)]);
        const d1 = await r1.json(), d2 = await r2.json();
        if (!r1.ok || !d1.success) throw new Error((d1.error || 'Falha ao carregar a lei') + (d1.detalhe ? ` (${d1.detalhe})` : ''));
        leiDados = d1;
        leiMeus = (r2.ok && d2.success) ? d2 : { grifos: [], notas: [], alteracoes: {} };
        leiLeituras = new Map(((r2.ok && d2.success && d2.leituras) || []).map(l => [l.blocoId, l]));
        leiParei = (r2.ok && d2.success && d2.parei) || null;
    } catch (err) {
        el.innerHTML = `<p class="questoes-vazio">${escaparHtml(err.message)}</p><button type="button" class="btn-secundario" onclick="leiVoltar()">← Voltar</button>`;
        return;
    }
    if (leiAberta !== id) { leiBlocosAbertos = new Set(); leiCapsAbertos = new Set(); leiFiltroMarc = null; leiTrechoAberto = null; leiAnotAbertas = new Set(); leiResetEdicao(); }   // ids de uma lei não valem na outra
    leiAberta = id;
    leiBusca = '';
    leiIndexar();
    const meta = leisLista.find(x => x.id === id);
    if (meta) leiSalvarTotal(id, meta.totalArtigos, leiIdx.blocos.length);
    renderizarLei();
    leiCarregarTempos().then(() => { if (leiTrechoAberto && viewAtual === 'leis') leiRenderLeitura(); });
}

function leiResetEdicao() {
    leiAlvos = []; leiPincel = null; leiHist = { desfazer: [], refazer: [] }; leiAlias = new Map(); leiConfigAberta = false;   // ids e histórico são de uma lei só
}

function leiVoltar() {
    leiAberta = null; leiDados = null; leiIdx = null; leiTrechoAberto = null; leiParei = null;
    leiResetEdicao();
    leiTempos = new Map();
    leiCronSincronizar();
    renderizarLeisInicio();
    // atualiza os "X de Y lidos" com o que foi marcado enquanto a lei estava aberta
    fetch('/api/leis/leituras/resumo').then(r => r.json()).then(d => { if (d.success && !leiAberta && viewAtual === 'leis') { leiResumoLidos = d.lidos || {}; renderizarLeisInicio(); } }).catch(() => {});
    leiCalcularTotaisFaltantes();
}

// Índices: TRECHOS (a unidade de leitura) e artigos com seus filhos.
// 1º o texto é separado por Capítulo (Parte/Livro/Título viram só cabeçalho acima); 2º cada capítulo é quebrado
// em trechos curtos de até 5 artigos / ~7 mil letras (artigo gigante, como o art. 5º, fica sozinho) — e também
// numa nova Seção, quando o trecho já tem 3 artigos. O 1º trecho do capítulo mantém o id do capítulo (o "lido"
// marcado antes continua valendo); os seguintes ganham "~2", "~3"...
function leiRotuloDe(it) {
    const m = it && it.texto && it.texto.match(/^Art\.?\s*[\d.]+\s*[º°o]?(?:-[A-Z]+)?/);
    return m ? m[0].replace(/^Art\.?\s*/, '').replace(/\s+/g, ' ').trim().replace(/\.$/, '') : '';
}

function leiDividirCapitulo(cap) {
    const grupos = [];
    let pend = [], atual = null;
    for (const it of cap.itens) {
        if (it.k === 'art') { atual = { est: pend, itens: [it], art: it.id, chars: (it.texto || '').length }; pend = []; grupos.push(atual); }
        else if (it.k === 'est' || !atual) pend.push(it);
        else { atual.itens.push(it); atual.chars += (it.texto || '').length; }
    }
    if (pend.length) { if (atual) atual.itens.push(...pend); else grupos.push({ est: pend, itens: [], art: null, chars: 0 }); }
    const partes = [];
    let cur = null;
    for (const g of grupos) {
        const quebra = cur && (cur.arts >= 5 || cur.chars + g.chars > 7000 || (g.est.length && cur.arts >= 3));
        if (!cur || quebra) { cur = { itens: [], artIds: [], arts: 0, chars: 0 }; partes.push(cur); }
        cur.itens.push(...g.est, ...g.itens);
        if (g.art) { cur.artIds.push(g.art); cur.arts++; }
        cur.chars += g.chars;
    }
    return partes.map((p, k) => ({ id: k === 0 ? cap.id : `${cap.id}~${k + 1}`, capId: cap.id, rot: cap.rot, nome: cap.nome, ctx: cap.ctx, itens: p.itens, artIds: p.artIds, parte: k + 1, partes: partes.length }));
}

// Pura (só depende dos itens): também serve para contar os trechos de uma lei sem abri-la.
function leiCalcTrechos(itens) {
    const blocos = [];
    const arts = new Map();          // artId -> itens do artigo (caput, §, incisos...)
    const rotulo = (e) => e ? e.rot + (e.nome ? ' — ' + e.nome : '') : '';
    let parte = null, livro = null, titulo = null, bloco = null;
    const ctxAtual = () => [rotulo(parte), rotulo(livro)].filter(Boolean).join(' · ');
    const novoBloco = (id, rot, nome, ctx) => { bloco = { id, rot, nome, ctx, itens: [], artIds: [] }; blocos.push(bloco); };
    for (const it of itens) {
        if (it.k === 'est') {
            if (it.tipo === 'parte') { parte = it; livro = null; titulo = null; bloco = null; continue; }
            if (it.tipo === 'livro') { livro = it; titulo = null; bloco = null; continue; }
            if (it.tipo === 'titulo' || it.tipo === 'adct') {
                // O Título só abre um bloco próprio se tiver artigos antes do 1º Capítulo (ou nenhum Capítulo);
                // bloco vazio é descartado no fim.
                titulo = it;
                novoBloco(it.id, it.rot, it.nome, ctxAtual());
                continue;
            }
            if (it.tipo === 'capitulo') {
                // Parte/Livro/Título ficam como cabeçalho acima do Capítulo.
                novoBloco(it.id, it.rot, it.nome, [ctxAtual(), rotulo(titulo)].filter(Boolean).join(' · '));
                continue;
            }
        }
        if (!bloco) {
            // Artigos soltos (sem Título): usam o Livro/Parte como cabeçalho; na CF não ocorre.
            const e = livro || parte;
            novoBloco(e ? e.id : 'bloco-inicial', e ? e.rot : 'Texto', e ? e.nome : '', livro && parte ? rotulo(parte) : '');
        }
        bloco.itens.push(it);
        if (it.k === 'art') {
            bloco.artIds.push(it.id);
            arts.set(it.id, [it]);
        } else if (it.k !== 'est' && it.art && arts.has(it.art)) {
            arts.get(it.art).push(it);
        }
    }
    const trechos = [];
    for (const cap of blocos.filter(b => b.itens.length)) trechos.push(...leiDividirCapitulo(cap));
    const largura = Math.max(2, String(trechos.length).length);
    trechos.forEach((t, i) => {
        t.n = i + 1;
        t.num = String(i + 1).padStart(largura, '0');
        const a = leiRotuloDe(arts.get(t.artIds[0]) && arts.get(t.artIds[0])[0]);
        const z = leiRotuloDe(arts.get(t.artIds[t.artIds.length - 1]) && arts.get(t.artIds[t.artIds.length - 1])[0]);
        t.intervalo = !a ? '' : (a === z || !z ? `Art. ${a}` : `Arts. ${a} a ${z}`);
    });
    const blocoDoArt = new Map();
    trechos.forEach(b => b.artIds.forEach(a => blocoDoArt.set(a, b.id)));
    return { trechos, arts, blocoDoArt };
}

function leiIndexar() {
    const r = leiCalcTrechos(leiDados.itens);
    leiIdx = { blocos: r.trechos, arts: r.arts, blocoDoArt: r.blocoDoArt, porId: new Map(r.trechos.map(t => [t.id, t])) };
}

function leiGrifosPorDisp() {
    const m = new Map();
    for (const g of leiMeus.grifos) {
        if (g.orfao) continue;
        if (!m.has(g.dispId)) m.set(g.dispId, []);
        m.get(g.dispId).push(g);
    }
    return m;
}
const leiNotaDoArt = (artId) => leiMeus.notas.find(n => n.dispId === artId) || null;
const leiArtTemMarca = (artId) => leiMeus.notas.some(n => n.dispId === artId)
    || leiMeus.grifos.some(g => g.dispId.split('.')[0] === artId);

function leiNormalizar(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function renderizarLei() {
    const el = document.getElementById('leis-conteudo');
    const l = leiDados.lei;
    const emTrecho = !!(leiTrechoAberto && leiIdx.porId.has(leiTrechoAberto));
    if (!emTrecho) leiTrechoAberto = null;
    const fonteCtl = `<span class="lei-fonte-ctl">Tamanho do texto
                    <button type="button" class="btn-secundario" onclick="leiFonte(-1)" aria-label="Diminuir a letra">A−</button>
                    <span id="lei-fonte-val">${Number(leiPrefs.fonte) || 15}</span>
                    <button type="button" class="btn-secundario" onclick="leiFonte(1)" aria-label="Aumentar a letra">A+</button>
                </span>
                <button type="button" class="btn-secundario lei-corrido-btn${leiPrefs.corrido ? ' ativo' : ''}" aria-pressed="${!!leiPrefs.corrido}" onclick="leiPref('corrido', !leiPrefs.corrido)" title="Mostra artigos, parágrafos e incisos todos alinhados à esquerda, sem recuo">☰ Texto corrido: ${leiPrefs.corrido ? 'ligado' : 'desligado'}</button>`;
    const checks = `${emTrecho ? '' : `<label><input type="checkbox" ${leiPrefs.soMeus ? 'checked' : ''} onchange="leiPref('soMeus', this.checked)"> Só meus grifos e anotações</label>`}
                <label><input type="checkbox" ${leiPrefs.notasLeg ? 'checked' : ''} onchange="leiPref('notasLeg', this.checked)"> Mostrar "Redação dada…"</label>`;
    const opcoes = emTrecho
        ? `<div class="lei-opcoes">${fonteCtl}<details class="lei-mais-opcoes"><summary>Mais opções</summary>${checks}</details></div>`
        : `<div class="lei-opcoes">${fonteCtl}${checks}</div>`;
    el.innerHTML = emTrecho ? `
        <section class="painel-bloco">
            <button type="button" class="lei-voltar" onclick="leiFecharTrecho()">← Voltar</button>
            <div class="painel-bloco-header"><h2>📖 ${escaparHtml(l.nome)}</h2></div>
            ${opcoes}
            ${leiHtmlFita()}
            <div id="lei-leitura" class="lei-leitura"></div>
        </section>` : `
        <section class="painel-bloco">
            <button type="button" class="lei-voltar" onclick="leiVoltar()">← Voltar</button>
            <div class="painel-bloco-header"><h2>📖 ${escaparHtml(l.nome)}</h2></div>
            <p class="questoes-topico-sub">Texto do Planalto · conferido em ${leiFormatarData(l.verificadoEm)}${l.verificadoEm && Date.now() - new Date(l.verificadoEm).getTime() > 3 * 86400000 ? ' <span class="lei-aviso-desatualizada" title="O servidor não conseguiu conferir o Planalto nos últimos dias">⚠ sem conferência recente</span>' : ''}${l.atualizadoEm ? ` · última alteração do texto em ${leiFormatarData(l.atualizadoEm)}` : ''}</p>
            <div class="lei-ferramentas">
                <input type="search" id="lei-busca" placeholder="Buscar: art. 5, ou uma palavra" value="${escaparHtml(leiBusca)}" oninput="leiBuscarDigitando()" autocomplete="off">
                <button type="button" class="btn-secundario" onclick="leiAlternarMudancas()">🔔 O que mudou</button>
                <button type="button" class="btn-secundario" onclick="leiAlternarLimpar()">🧹 Limpar…</button>
            </div>
            <div id="lei-limpar-box">${leiLimparAberto ? leiHtmlLimpar() : ''}</div>
            <p class="questoes-topico-sub" id="lei-progresso-geral">${escaparHtml(leiTextoProgressoGeral())}</p>
            <p class="questoes-topico-sub lei-ajuda"><strong>O que é um trecho?</strong> Um pedaço da lei com até 5 artigos, dentro de um capítulo — como uma "aula" de leitura. Leia, toque na ★ quando terminar e acompanhe sua %.</p>
            <div id="lei-marc-filtro">${leiHtmlFiltroMarc()}</div>
            ${opcoes}
            <div id="lei-mudancas" style="display:none;"></div>
            <div id="lei-leitura" class="lei-leitura"></div>
        </section>`;
    el.style.setProperty('--lei-fonte', (Number(leiPrefs.fonte) || 15) + 'px');
    if (el.classList) el.classList.toggle('lei-corrido', !!leiPrefs.corrido);   // sem recuo: tudo alinhado à esquerda
    leiRenderLeitura();
}

// Aumenta/diminui a letra do texto das leis (só desta tela; vale para as 5 leis).
function leiFonte(delta) {
    leiPrefs.fonte = Math.min(30, Math.max(12, (Number(leiPrefs.fonte) || 15) + delta));
    leiSalvarPrefs();
    const el = document.getElementById('leis-conteudo');
    if (el) el.style.setProperty('--lei-fonte', leiPrefs.fonte + 'px');
    const v = document.getElementById('lei-fonte-val');
    if (v) v.textContent = leiPrefs.fonte;
}

function leiPref(chave, valor) {
    leiPrefs[chave] = valor;
    leiSalvarPrefs();
    if (chave === 'corrido') return renderizarLei();   // o botão e a classe do texto mudam juntos
    leiRenderLeitura();
}

function leiBuscarDigitando() {
    clearTimeout(leiBuscaTimer);
    leiBuscaTimer = setTimeout(() => {
        leiBusca = document.getElementById('lei-busca').value.trim();
        leiRenderLeitura();
    }, 250);
}

// Decide o que mostrar na área de leitura: busca > "só meus" > lista de blocos.
function leiRenderLeitura() {
    const area = document.getElementById('lei-leitura');
    if (!area || !leiIdx) return;
    leiCronSincronizar();
    leiEsconderBarra();
    if (leiTrechoAberto && leiIdx.porId.has(leiTrechoAberto)) {
        area.innerHTML = leiHtmlBloco(leiIdx.porId.get(leiTrechoAberto));
        leiAtualizarProgresso();
        return;
    }
    if (leiFiltroMarc) { area.innerHTML = leiHtmlMarcados(leiFiltroMarc); return; }
    if (leiBusca) {
        const ids = leiBuscarArtigos(leiBusca);
        area.innerHTML = ids.length
            ? `<p class="questoes-topico-sub">${ids.length}${ids.length >= 40 ? '+' : ''} artigo(s) encontrado(s)</p>${ids.map(leiHtmlArtigo).join('')}`
            : '<p class="questoes-vazio">Nada encontrado.</p>';
        return;
    }
    if (leiPrefs.soMeus) {
        const ids = [...leiIdx.arts.keys()].filter(leiArtTemMarca);
        area.innerHTML = ids.length
            ? ids.map(leiHtmlArtigo).join('')
            : '<p class="questoes-vazio">Você ainda não grifou nem anotou nada nesta lei. Selecione um trecho do texto para grifar.</p>';
        return;
    }
    area.innerHTML = leiHtmlListaTrechos();
}

// "Tudo que marquei como 🎯": lista, na ordem da lei, os trechos que têm aquele marcador (com o comentário, se houver).
function leiHtmlFiltroMarc() {
    const defs = leiMarcadores().map((m, i) => m ? { n: i + 1, m } : null).filter(Boolean);
    if (!defs.length) return '';
    return `<div class="lei-marc-filtro"><span class="lei-marc-filtro-tit">Ver o que marquei como:</span>${defs.map(d => {
        const q = leiMeus.grifos.filter(g => !g.orfao && leiEstiloDe(g).m === d.n).length;
        return `<button type="button" class="lei-marc-chip${leiFiltroMarc === d.n ? ' on' : ''}" data-n="${d.n}" aria-pressed="${leiFiltroMarc === d.n}" onclick="leiFiltrarMarc(Number(this.dataset.n))">${escaparHtml(d.m.e)} ${escaparHtml(d.m.n)} <b>${q}</b></button>`;
    }).join('')}</div>`;
}
function leiFiltrarMarc(n) {
    leiFiltroMarc = leiFiltroMarc === n ? null : n;
    const box = document.getElementById('lei-marc-filtro');
    if (box) box.innerHTML = leiHtmlFiltroMarc();
    leiRenderLeitura();
}
function leiHtmlMarcados(n) {
    const mc = leiMarc(n);
    const ordem = new Map([...leiIdx.arts.keys()].map((a, i) => [a, i]));
    const gs = leiMeus.grifos.filter(g => !g.orfao && leiEstiloDe(g).m === n)
        .sort((x, y) => (ordem.get(x.dispId.split('.')[0]) ?? 1e9) - (ordem.get(y.dispId.split('.')[0]) ?? 1e9) || x.dispId.localeCompare(y.dispId) || x.ini - y.ini);
    const cab = `<p class="questoes-topico-sub">${mc ? escaparHtml(mc.e + ' ' + mc.n) : 'Marcador'} — ${gs.length} trecho(s) nesta lei</p>`;
    if (!gs.length) return cab + '<p class="questoes-vazio">Você ainda não marcou nada com este marcador nesta lei. Selecione um trecho e toque no marcador.</p>';
    return cab + gs.map(g => {
        const artId = g.dispId.split('.')[0];
        const t = leiIdx.porId.get(leiIdx.blocoDoArt.get(artId));
        const rot = leiRotuloDe(leiIdx.arts.get(artId) && leiIdx.arts.get(artId)[0]);
        return `<div class="lei-marc-item">
            <div class="lei-marc-meta">${mc ? escaparHtml(mc.e) : ''} ${rot ? 'Art. ' + escaparHtml(rot) : escaparHtml(artId)}${t ? ` · trecho ${escaparHtml(t.num)}` : ''}</div>
            <div class="lei-marc-texto">“${escaparHtml(g.trecho)}”</div>
            ${g.notaM ? `<div class="lei-marc-anot">✍️ ${leiNotaParaHtml(g.notaM)}</div>` : ''}
            ${g.nota ? `<div class="lei-nota-texto">📝 ${leiNotaParaHtml(g.nota)}</div>` : ''}
            <button type="button" class="btn-secundario" data-art="${escaparHtml(artId)}" onclick="leiIrParaArtigo(this.dataset.art)">Ir para o artigo</button>
        </div>`;
    }).join('');
}

function leiBuscarArtigos(q) {
    // Aceita "art. 1.045", "1045", "121-A", "359 M A" (CP).
    const m = q.match(/^(?:art(?:igo)?\.?\s*)?(\d+(?:\.\d{3})*)\s*[º°o]?\s*(?:-?\s*([a-z](?:[\s-]?[a-z])?))?\s*$/i);
    const ids = [];
    if (m) {
        const base = `art-${m[1].replace(/\./g, '')}${m[2] ? '-' + m[2].toUpperCase().replace(/[\s-]+/g, '-') : ''}`;
        if (leiIdx.arts.has(base)) ids.push(base);
        if (leiIdx.arts.has('adct-' + base)) ids.push('adct-' + base);
        if (ids.length) return ids;
    }
    const termo = leiNormalizar(q);
    if (termo.length < 3) return [];
    for (const [artId, itens] of leiIdx.arts) {
        if (itens.some(i => leiNormalizar(i.texto).includes(termo))) {
            ids.push(artId);
            if (ids.length >= 40) break;
        }
    }
    return ids;
}

const leiDataCurta = (v) => { const d = new Date(v); return isNaN(d) ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' }); };

function leiTextoProgressoGeral() {
    const total = leiIdx ? leiIdx.blocos.length : 0;
    const lidos = leiIdx ? leiIdx.blocos.filter(b => leiLeituras.has(b.id)).length : 0;
    return total ? `Lidos: ${lidos} de ${total} trechos (${Math.round(100 * lidos / total)}%)` : '';
}

// Linha "Marcar como lido" / "Lido em ..." (fim do trecho aberto).
function leiHtmlLido(b) {
    const l = leiLeituras.get(b.id);
    const id = escaparHtml(b.id);
    if (!l) return `<div class="lei-lido-linha"><button type="button" class="lei-lido-btn" data-bloco="${id}" onclick="leiMarcarLido(this.dataset.bloco, true)">★ Marcar como lido</button></div>`;
    return `<div class="lei-lido-linha lei-lido-ok">★ Lido em ${escaparHtml(leiFormatarData(l.lidoEm))}${l.vezes > 1 ? ` · ${Number(l.vezes)} leituras` : ''}
        <button type="button" class="btn-secundario" data-bloco="${id}" onclick="leiMarcarLido(this.dataset.bloco, true)">Li de novo hoje</button>
        <button type="button" class="btn-secundario" data-bloco="${id}" onclick="leiMarcarLido(this.dataset.bloco, false)">Desmarcar</button></div>`;
}

function leiTituloTrecho(b) { return `${b.num} · ${b.intervalo || b.rot}`; }
function leiSubTrecho(b) { return `${b.rot}${b.nome ? ' — ' + b.nome : ''}`; }

// Texto "Parei em Art. X (trecho NN)" (vazio se não há marca ou se o artigo não existe mais).
function leiTextoParei() {
    if (!leiParei || !leiIdx || !leiIdx.arts.has(leiParei.artId)) return '';
    const t = leiIdx.porId.get(leiIdx.blocoDoArt.get(leiParei.artId));
    return `🔖 Parei em Art. ${leiRotuloDe(leiIdx.arts.get(leiParei.artId)[0]) || leiParei.artId}${t ? ` (trecho ${t.num})` : ''}`;
}

// Trecho aberto: cabeçalho fixo (voltar, nº, intervalo, % e barra), os artigos e, no fim, marcar como lido,
// onde parei e anterior/próximo.
function leiHtmlBloco(b) {
    const marcas = b.artIds.filter(leiArtTemMarca).length;
    const l = leiLeituras.get(b.id);
    const pos = leiIdx.blocos.indexOf(b);
    const ant = leiIdx.blocos[pos - 1], prox = leiIdx.blocos[pos + 1];
    return `
        <div class="lei-bloco lei-trecho-aberto${l ? ' lei-bloco-lido' : ''}" data-bloco="${escaparHtml(b.id)}">
            <div class="lei-bloco-cab lei-cab-fixa">
                <button type="button" class="lei-bloco-titulo" onclick="leiFecharTrecho()" title="Voltar à lista de trechos">
                    <span class="lei-seta">←</span>
                    <span class="lei-bloco-nome"><strong>${escaparHtml(leiTituloTrecho(b))}</strong><span class="lei-bloco-sub">${escaparHtml(leiSubTrecho(b))}</span></span>
                    <span class="lei-pct" data-pct title="Onde você está neste trecho"></span>
                    ${l ? `<span class="lei-lido-badge" title="Lido em ${escaparHtml(leiFormatarData(l.lidoEm))}">★ ${escaparHtml(leiDataCurta(l.lidoEm))}</span>` : ''}
                    ${leiTempos.has(b.id) ? `<span class="lei-tempo-lido" title="Tempo total que você já cronometrou neste trecho">⏱ ${Math.max(1, Math.round(leiTempos.get(b.id).segundos / 60))} min</span>` : ''}
                    ${marcas ? `<span class="lei-contador" title="Artigos com grifo ou anotação seus">${marcas}</span>` : ''}
                </button>
                <div class="lei-prog"><div class="lei-prog-barra" data-prog></div></div>
            </div>
            <div class="lei-bloco-corpo">
                ${leiHtmlItensBloco(b)}
                ${leiHtmlLido(b)}
                <div class="lei-parei-linha">
                    <span id="lei-parei-info">${escaparHtml(leiTextoParei())}</span>
                </div>
                <div class="lei-nav-trechos">
                    <button type="button" class="btn-secundario" ${ant ? `data-bloco="${escaparHtml(ant.id)}" onclick="leiAbrirTrecho(this.dataset.bloco)"` : 'disabled'}>← Trecho anterior</button>
                    <button type="button" ${prox ? `data-bloco="${escaparHtml(prox.id)}" onclick="leiAbrirTrecho(this.dataset.bloco)"` : 'disabled'}>Próximo trecho →</button>
                </div>
            </div>
        </div>`;
}

// ---- Lista de trechos (como no "índice" de um curso): nº, artigos, status, estrela de lido.
function leiEstadoTrecho(b) {
    if (leiLeituras.has(b.id)) return 'lido';
    if ((leiParei && b.artIds.includes(leiParei.artId)) || b.artIds.some(leiArtTemMarca)) return 'andamento';
    return 'novo';
}

function leiHtmlCartaoTrecho(b) {
    const l = leiLeituras.get(b.id);
    const est = leiEstadoTrecho(b);
    const pareiAqui = leiParei && b.artIds.includes(leiParei.artId) && leiIdx.arts.has(leiParei.artId);
    const status = est === 'lido'
        ? `★ Lido em ${leiFormatarData(l.lidoEm)}${l.vezes > 1 ? ` · ${Number(l.vezes)} leituras` : ''}`
        : est === 'andamento' ? `Em andamento${pareiAqui ? ' · 🔖 Art. ' + leiRotuloDe(leiIdx.arts.get(leiParei.artId)[0]) : ''}` : 'Não iniciado';
    const botao = est === 'lido' ? 'Reler' : est === 'andamento' ? 'Continuar' : 'Começar';
    return `<div class="lei-trecho lei-trecho-${est}" data-bloco="${escaparHtml(b.id)}">
        <button type="button" class="lei-trecho-corpo" onclick="leiAbrirTrecho(this.closest('.lei-trecho').dataset.bloco)">
            <span class="lei-trecho-n">${escaparHtml(b.num)}</span>
            <span class="lei-trecho-txt">
                <span class="lei-trecho-tit">${escaparHtml(b.intervalo || b.rot)}</span>
                <span class="lei-trecho-st">${escaparHtml(status)}</span>
            </span>
            <span class="lei-pilula">${botao}</span>
        </button>
        <button type="button" class="lei-estrela${l ? ' on' : ''}" aria-pressed="${!!l}" title="${l ? 'Lido em ' + escaparHtml(leiFormatarData(l.lidoEm)) + ' (toque para desmarcar)' : 'Marcar como lido'}" aria-label="${l ? 'Desmarcar como lido' : 'Marcar como lido'}" onclick="leiEstrela(this.closest('.lei-trecho').dataset.bloco)">${l ? '★' : '☆'}</button>
    </div>`;
}

function leiHtmlListaTrechos() {
    let ultimoCtx = '';
    const topo = leiTextoParei()
        ? `<button type="button" class="lei-continuar" onclick="leiIrParaParei()">${escaparHtml(leiTextoParei())} · continuar de onde parei →</button>` : '';
    // Agrupa os trechos por capítulo (cada capítulo é um toggle, minimizado até a pessoa tocar).
    const caps = [];
    for (const b of leiIdx.blocos) {
        let c = caps[caps.length - 1];
        if (!c || c.id !== b.capId) { c = { id: b.capId, rot: b.rot, nome: b.nome, ctx: b.ctx, trechos: [] }; caps.push(c); }
        c.trechos.push(b);
    }
    // Artigos sem capítulo/título caem num bloco "Texto" artificial ('bloco-inicial'): um toggle chamado
    // "Texto" não diz nada ao aluno, então esses trechos aparecem direto, sem agrupamento.
    const capsReais = caps.filter(c => c.id !== 'bloco-inicial');
    const todosAbertos = capsReais.length && capsReais.every(c => leiCapsAbertos.has(c.id));
    const barra = capsReais.length > 1 ? `<div class="lei-caps-barra"><button type="button" class="btn-secundario" onclick="leiCapsTodos(${todosAbertos ? 'false' : 'true'})">${todosAbertos ? '▴ Recolher todos' : '▾ Expandir todos'}</button></div>` : '';
    return topo + barra + caps.map(c => {
        if (c.id === 'bloco-inicial') return c.trechos.map(leiHtmlCartaoTrecho).join('');
        let cab = '';
        if (c.ctx && c.ctx !== ultimoCtx) cab += `<div class="lei-contexto">${escaparHtml(c.ctx)}</div>`;
        ultimoCtx = c.ctx || ultimoCtx;
        const aberto = leiCapsAbertos.has(c.id);
        const lidos = c.trechos.filter(t => leiLeituras.has(t.id)).length;
        const temParei = leiParei && c.trechos.some(t => t.artIds.includes(leiParei.artId));
        return cab + `<div class="lei-cap${aberto ? ' aberto' : ''}" data-cap="${escaparHtml(c.id)}">
            <button type="button" class="lei-cap-cab" aria-expanded="${aberto}" onclick="leiAlternarCap(this.closest('.lei-cap').dataset.cap)">
                <span class="lei-seta">${aberto ? '▾' : '▸'}</span>
                <span class="lei-cap-nome"><strong>${escaparHtml(c.rot)}</strong>${c.nome ? ' — ' + escaparHtml(c.nome) : ''}</span>
                ${temParei ? '<span class="lei-cap-parei" title="Você parou aqui">🔖</span>' : ''}
                <span class="lei-cap-cont${lidos === c.trechos.length ? ' completo' : ''}" title="Trechos lidos neste capítulo">${lidos}/${c.trechos.length}</span>
            </button>
            ${aberto ? `<div class="lei-cap-corpo">${c.trechos.map(leiHtmlCartaoTrecho).join('')}</div>` : ''}
        </div>`;
    }).join('');
}

function leiAlternarCap(id) {
    if (leiCapsAbertos.has(id)) leiCapsAbertos.delete(id); else leiCapsAbertos.add(id);
    leiRenderLeitura();
}
function leiCapsTodos(abrir) {
    leiCapsAbertos = abrir ? new Set(leiIdx.blocos.map(b => b.capId)) : new Set();
    leiRenderLeitura();
}

function leiAbrirTrecho(id) {
    if (!leiIdx || !leiIdx.porId.has(id)) return;
    leiTrechoAberto = id;
    leiCapsAbertos.add(leiIdx.porId.get(id).capId);
    leiBusca = '';
    renderizarLei();
    const b = leiIdx.porId.get(id);
    const alvo = leiParei && b.artIds.includes(leiParei.artId) ? document.getElementById('lei-art-' + leiParei.artId) : null;
    if (alvo) alvo.scrollIntoView({ block: 'center' });
    else if (window.scrollTo) window.scrollTo(0, 0);
}

function leiFecharTrecho() {
    const id = leiTrechoAberto;
    leiTrechoAberto = null;
    const t = id && leiIdx.porId.get(id);
    if (t) leiCapsAbertos.add(t.capId);   // volta com o capítulo daquele trecho aberto
    renderizarLei();
    const card = id && document.querySelector ? document.querySelector(`.lei-trecho[data-bloco="${CSS.escape(id)}"]`) : null;
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center' });
}

function leiIrParaParei() { if (leiParei) leiIrParaArtigo(leiParei.artId); }

// A estrela da lista: marca como lido na hora; para desmarcar pergunta antes (a data some).
function leiEstrela(blocoId) {
    if (leiLeituras.has(blocoId) && typeof confirm === 'function' && !confirm('Desmarcar este trecho como lido? A data da leitura será apagada.')) return;
    return leiMarcarLido(blocoId, !leiLeituras.has(blocoId));
}

async function leiMarcarLido(blocoId, lido) {
    try {
        const dados = await leiApi(`/api/leis/${encodeURIComponent(leiAberta)}/leituras`, 'PUT', { blocoId, lido: !!lido });
        if (dados.lido) leiLeituras.set(blocoId, { blocoId, lidoEm: dados.lidoEm, vezes: dados.vezes });
        else leiLeituras.delete(blocoId);
    } catch (err) { return leiAvisarErro(err); }
    const b = leiIdx.porId.get(blocoId);
    const aberto = document.querySelector(`.lei-bloco[data-bloco="${CSS.escape(blocoId)}"]`);
    const cartao = document.querySelector(`.lei-trecho[data-bloco="${CSS.escape(blocoId)}"]`);
    if (b && aberto) aberto.outerHTML = leiHtmlBloco(b);
    if (b && cartao) { if (leiRenderLeitura) leiRenderLeitura(); }   // redesenha a lista: o contador X/Y do capítulo também muda
    const g = document.getElementById('lei-progresso-geral');
    if (g) g.textContent = leiTextoProgressoGeral();
    leiAtualizarProgresso();
}

// "Marcar onde parei" (botão ao lado de "Anotar" em cada artigo): guarda aquele artigo; tocar de novo tira a marca.
async function leiMarcarParei(artId) {
    if (!artId || !leiIdx || !leiIdx.arts.has(artId)) return;
    const tirar = !!(leiParei && leiParei.artId === artId);
    const antigo = leiParei ? leiParei.artId : null;
    try {
        const dados = await leiApi(`/api/leis/${encodeURIComponent(leiAberta)}/parei`, 'PUT', { artId: tirar ? '' : artId });
        leiParei = dados.parei ? { artId: dados.parei.artId, em: dados.parei.em } : null;
    } catch (err) { return leiAvisarErro(err); }
    leiAtualizarArtigosDe([artId, ...(antigo && antigo !== artId ? [antigo] : [])]);
    const info = document.getElementById('lei-parei-info');
    if (info) info.textContent = leiTextoParei();
}

// "Onde estou": para cada capítulo aberto, a % já percorrida (usando uma linha de leitura a 30% da altura
// da tela) e o artigo que está nessa linha. Atualiza só o texto/barrinha, sem redesenhar nada.
function leiRotuloArt(artId) {
    const it = leiIdx && leiIdx.arts.get(artId);
    const m = it && it[0] && it[0].texto.match(/^Art\.?\s*[\d.]+\s*[º°o]?(?:-[A-Z]+)?/);
    return m ? m[0].replace(/\s+/g, ' ').trim().replace(/\.$/, '') : '';
}
// O artigo que está na "linha de leitura" (30% da altura da tela), se houver.
function leiArtNaLinha(corpo) {
    const linha = (window.innerHeight || 640) * 0.3;
    for (const art of corpo.querySelectorAll('.lei-art')) {
        const ra = art.getBoundingClientRect();
        if (ra.top <= linha && ra.bottom >= linha) return art;
    }
    return null;
}
function leiAtualizarProgresso() {
    if (viewAtual !== 'leis' || !leiIdx || !document.querySelectorAll) return;
    const H = window.innerHeight || 640, linha = H * 0.3;
    document.querySelectorAll('.lei-bloco-corpo').forEach(corpo => {
        const caixa = corpo.closest('.lei-bloco');
        if (!caixa) return;
        const r = corpo.getBoundingClientRect();
        const pct = Math.max(0, Math.min(100, Math.round((linha - r.top) / Math.max(1, r.height) * 100)));
        let rotulo = '';
        if (r.top < H && r.bottom > 0) {
            for (const art of corpo.querySelectorAll('.lei-art')) {
                const ra = art.getBoundingClientRect();
                if (ra.top <= linha && ra.bottom >= linha) { rotulo = leiRotuloArt(art.dataset.art); break; }
            }
        }
        const el = caixa.querySelector('[data-pct]'), barra = caixa.querySelector('[data-prog]');
        if (el) el.textContent = (rotulo ? rotulo + ' · ' : '') + pct + '%';
        if (barra) barra.style.width = pct + '%';
    });
}

function leiHtmlItensBloco(b) {
    // Agrupa em artigos (com filhos) e mostra Capítulos/Seções como subtítulos.
    return b.itens.map(it => {
        if (it.k === 'est') {
            return `<div class="lei-subtitulo"><strong>${escaparHtml(it.rot)}</strong>${it.nome ? ' — ' + escaparHtml(it.nome) : ''}</div>`;
        }
        return it.k === 'art' ? leiHtmlArtigo(it.id) : '';
    }).join('');
}

// ---------- Edição estilo Word: barra completa (no topo) + barra rápida (ao selecionar) ----------
// Cada trecho grifado guarda um "estilo" como a formatação do Word: cor do fundo (marca-texto),
// cor da letra, negrito, itálico, sublinhado (simples/duplo/ondulado) e tachado. Os mesmos botões
// existem na barra completa (sempre no topo da lei) e na rápida (aparece ao selecionar/tocar num
// grifo, com as ferramentas que a pessoa escolheu em ⚙).

const LEI_NOMES_FUNDO = ['', 'Amarelo', 'Verde', 'Rosa', 'Azul', 'Laranja', 'Roxo', 'Ciano', 'Cinza'];
const LEI_NOMES_LETRA = ['', 'Vermelha', 'Azul', 'Verde', 'Laranja', 'Roxa', 'Cinza'];
const LEI_NOMES_SUBLINHADO = ['', 'simples', 'duplo', 'ondulado'];
const LEI_GRUPOS_FERR = [
    { nome: 'Marca-texto', ids: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'] },
    { nome: 'Cor da letra', ids: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'] },
    { nome: 'Texto', ids: ['b', 'i', 'u', 's', 'a'] },
    { nome: 'Marcadores', ids: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'] },
    { nome: 'Ações', ids: ['nota', 'pincel', 'desfazer', 'refazer', 'remover'] }
];
const LEI_NOMES_FERR = { b: 'Negrito', i: 'Itálico', u: 'Sublinhado (toque de novo: duplo, ondulado, tirar)', s: 'Tachado', a: 'CAIXA ALTA', nota: 'Comentário', pincel: 'Pincel de formatação', desfazer: 'Desfazer', refazer: 'Refazer', remover: 'Remover formatação (apaga o grifo deste trecho)' };
const LEI_RAPIDA_PADRAO = ['f1', 'f2', 'f3', 'f4', 'b', 'u', 'm1', 'm2', 'm3', 'nota', 'desfazer'];
const LEI_TODAS_FERR = LEI_GRUPOS_FERR.flatMap(g => g.ids);
// ---- Marcadores (importante / caiu em prova / pegadinha...): cada marcador é um emoji + um nome que a pessoa
// escolhe. Ficam guardados neste aparelho (como as outras preferências); o grifo só guarda o número (1-8).
const LEI_MARC_MAX = 8;
const LEI_MARC_PADRAO = [{ e: '🔥', n: 'Importante' }, { e: '🎯', n: 'Caiu em prova' }, { e: '⚠️', n: 'Pegadinha' }];
const LEI_EMOJIS = ['🔥', '⭐', '🎯', '⚠️', '❗', '❓', '💡', '📌', '🚨', '✅', '❌', '🧠', '⚖️', '🏛️', '📖', '🔑', '💥', '👀', '🤔', '😱', '🏆', '⏰', '📅', '🔁', '💬', '📎', '🔖', '🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '⬛'];
let leiEmojiSlot = null;              // posição (0-7) do marcador que está escolhendo emoji

function leiLimparMarcadores(v) {
    if (!Array.isArray(v)) return null;
    return v.slice(0, LEI_MARC_MAX).map(m => (m && typeof m.e === 'string' && m.e.trim()) ? { e: m.e.trim().slice(0, 8), n: String(m.n || '').slice(0, 24) } : null);
}
function leiMarcadores() {
    const arr = Array.isArray(leiPrefs.marcadores) ? leiPrefs.marcadores : LEI_MARC_PADRAO;
    return Array.from({ length: LEI_MARC_MAX }, (_, i) => (arr[i] && arr[i].e) ? { e: arr[i].e, n: arr[i].n || '' } : null);
}
const leiMarc = (n) => leiMarcadores()[Number(n) - 1] || null;
function leiGravarMarcadores(arr) { leiPrefs.marcadores = arr; leiSalvarPrefs(); leiRefazerConfig(); }
function leiMarcNome(i, valor) { const a = leiMarcadores(); if (a[i]) { a[i].n = String(valor).trim().slice(0, 24); leiGravarMarcadores(a); } }
function leiMarcAbrirEmoji(i) { leiEmojiSlot = leiEmojiSlot === i ? null : i; leiRefazerConfig(); }
function leiMarcEmoji(emoji) {
    const e = String(emoji || '').trim().slice(0, 8);
    const a = leiMarcadores();
    if (e && leiEmojiSlot !== null && a[leiEmojiSlot]) a[leiEmojiSlot].e = e;
    leiEmojiSlot = null;
    leiGravarMarcadores(a);
}
function leiMarcNovo() {
    const a = leiMarcadores();
    const i = a.findIndex(m => !m);
    if (i < 0) return;
    a[i] = { e: '🔖', n: 'Novo marcador' };
    leiEmojiSlot = i;
    leiGravarMarcadores(a);
}
function leiMarcRemover(i) {
    const a = leiMarcadores();
    a[i] = null;
    if (leiEmojiSlot === i) leiEmojiSlot = null;
    leiGravarMarcadores(a);
}
function leiHtmlMarcadoresEditor() {
    const a = leiMarcadores();
    const linhas = a.map((m, i) => m ? `<div class="lei-marc-linha">
            <button type="button" class="lei-emoji-btn" data-i="${i}" title="Trocar o emoji" aria-label="Trocar o emoji de ${escaparHtml(m.n)}" onclick="leiMarcAbrirEmoji(Number(this.dataset.i))">${escaparHtml(m.e)}</button>
            <input type="text" class="lei-marc-nome" value="${escaparHtml(m.n)}" maxlength="24" placeholder="Nome do marcador" data-i="${i}" onchange="leiMarcNome(Number(this.dataset.i), this.value)">
            <button type="button" class="btn-secundario" data-i="${i}" title="Remover este marcador" aria-label="Remover o marcador ${escaparHtml(m.n)}" onclick="leiMarcRemover(Number(this.dataset.i))">🗑</button>
        </div>
        ${leiEmojiSlot === i ? `<div class="lei-emoji-caixa">${LEI_EMOJIS.map(e => `<button type="button" class="lei-emoji-op" data-emoji="${e}" onclick="leiMarcEmoji(this.dataset.emoji)">${e}</button>`).join('')}
            <input type="text" class="lei-emoji-livre" maxlength="8" placeholder="Ou digite/cole outro emoji" onchange="leiMarcEmoji(this.value)"></div>` : ''}` : '').join('');
    return `<div class="lei-config-grupo"><div class="lei-config-rotulo">Seus marcadores</div>
        <div class="lei-config-titulo"><span>Toque no emoji para trocar e escreva o nome que quiser. Depois use-os na barra para marcar um trecho (ex.: caiu em prova).</span></div>
        ${linhas}
        ${a.some(m => !m) ? '<button type="button" class="btn-secundario" onclick="leiMarcNovo()">＋ Novo marcador</button>' : ''}</div>`;
}


let leiAlvos = [];                    // ids dos grifos em edição (tocados, ou recém-criados pela ferramenta)
let leiPincel = null;                 // estilo copiado pelo pincel
let leiHist = { desfazer: [], refazer: [] };
let leiAlias = new Map();             // id antigo -> id novo (grifo recriado ao desfazer uma remoção)
let leiConfigAberta = false;
let leiDicaTexto = '';
let leiDicaTimer = null;
let leiBarraModo = 'ferr';            // 'ferr' | 'nota' | 'config'
let leiHideTimer = null;
let leiNotaModo = null;               // { tipo: 'nova' } ou { tipo: 'editar', gid }

function leiNomeFerr(id) {
    const mk = id.match(/^m(\d)$/);
    if (mk) { const m = leiMarc(mk[1]); return m ? `${m.e} ${m.n || 'Marcador'}` : 'Marcador'; }
    const m = id.match(/^([fc])(\d)$/);
    if (m) return m[1] === 'f' ? `Marca-texto ${LEI_NOMES_FUNDO[+m[2]]}` : `Letra ${LEI_NOMES_LETRA[+m[2]]}`;
    return LEI_NOMES_FERR[id] || id;
}
function leiRapida() {
    return Array.isArray(leiPrefs.rapida) ? leiPrefs.rapida.filter(id => LEI_TODAS_FERR.includes(id)) : LEI_RAPIDA_PADRAO.slice();
}

const leiGid = (id) => { let n = 0; while (leiAlias.has(id) && n++ < 50) id = leiAlias.get(id); return id; };
const leiGrifoPorId = (id) => { const alvo = leiGid(id); return leiMeus.grifos.find(g => g.id === alvo); };
const leiAlvosObjs = () => leiAlvos.map(leiGrifoPorId).filter(Boolean);
// Estilo normalizado; grifos antigos (só "cor") viram marca-texto dessa cor.
function leiEstiloDe(g) {
    const e = g && g.est ? g.est : (g && g.cor ? { f: g.cor } : {});
    return { f: Number(e.f) || 0, c: Number(e.c) || 0, b: e.b ? 1 : 0, i: e.i ? 1 : 0, u: Number(e.u) || 0, s: e.s ? 1 : 0, a: e.a ? 1 : 0, m: Number(e.m) || 0 };
}
function leiLimpoEst(e) {
    const o = {};
    for (const k of ['f', 'c', 'u', 'm']) if (e[k]) o[k] = e[k];
    for (const k of ['b', 'i', 's', 'a']) if (e[k]) o[k] = 1;
    return o;
}

// Texto de um dispositivo com os grifos aplicados (<mark>), sem mudar o texto.
// Onde vários grifos se sobrepõem, os estilos se somam (como no Word): o fundo e a cor da letra
// mais recentes vencem; negrito, itálico e tachado se acumulam.
// Tamanho do "rótulo" do começo do dispositivo (Art. 5º, §1º, Parágrafo único, I -, a)) para ficar em negrito.
// É só visual: o texto continua o mesmo, então os offsets dos grifos não mudam.
function leiTamRotulo(it) {
    const t = it.texto || '';
    let m = null;
    if (it.k === 'art') m = t.match(/^Art\.?\s*\d+(?:\.\d{3})*(?:[º°]|o(?![a-zà-ú]))?(?:\s*-\s*[A-Z]+)?\.?/);
    else if (it.k === 'inc') m = t.match(/^[IVXLCDM]+(?:-[A-Z])?\s*[-–—]/);
    else if (it.k === 'par') m = t.match(/^(?:§\s*\d+\s*[º°o]?(?:-[A-Z]+)?|Parágrafo\s+único)\.?/);
    else if (it.k === 'ali') m = t.match(/^[a-z]{1,2}\)/);
    return m ? m[0].trimEnd().length : 0;
}

function leiTextoComGrifos(item, grifos) {
    const texto = item.texto || '';
    const nRot = leiTamRotulo(item);
    const rot = (p) => `<span class="lei-rot">${p}</span>`;
    if (!grifos || !grifos.length) return nRot ? rot(escaparHtml(texto.slice(0, nRot))) + escaparHtml(texto.slice(nRot)) : escaparHtml(texto);
    const pontos = new Set([0, texto.length]);
    if (nRot > 0 && nRot < texto.length) pontos.add(nRot);
    grifos.forEach(g => { pontos.add(Math.min(g.ini, texto.length)); pontos.add(Math.min(g.fim, texto.length)); });
    const ordenados = [...pontos].sort((a, b) => a - b);
    let html = '';
    for (let i = 0; i < ordenados.length - 1; i++) {
        const a = ordenados[i], b = ordenados[i + 1];
        if (a === b) continue;
        let parte = escaparHtml(texto.slice(a, b));
        if (b <= nRot) parte = rot(parte);
        const cobrindo = grifos.filter(g => g.ini <= a && g.fim >= b);
        if (!cobrindo.length) { html += parte; continue; }
        const est = { f: 0, c: 0, b: 0, i: 0, u: 0, s: 0, a: 0, m: 0 };
        let nota = false, notaM = false;
        for (const g of cobrindo) {
            const e = leiEstiloDe(g);
            if (e.m) est.m = e.m;
            if (e.f) est.f = e.f;
            if (e.c) est.c = e.c;
            if (e.u) est.u = e.u;
            est.b |= e.b; est.i |= e.i; est.s |= e.s; est.a |= e.a;
            if (g.nota) nota = true;
            if (g.notaM) notaM = true;
        }
        const topo = cobrindo[cobrindo.length - 1];
        const cls = ['lei-grifo'];
        if (est.f) cls.push(`lei-f-${est.f}`);
        if (est.c) cls.push(`lei-c-${est.c}`);
        if (est.b) cls.push('lei-b');
        if (est.i) cls.push('lei-i');
        if (est.u) cls.push(`lei-u${est.u}`);
        if (est.s) cls.push('lei-s');
        if (est.a) cls.push('lei-a');
        if (nota) cls.push('lei-grifo-nota');
        if (notaM) cls.push('lei-grifo-notam');
        if (!est.f && !est.c && !est.b && !est.i && !est.u && !est.s && !est.a) cls.push('lei-so-nota');
        if (leiAlvos.length && leiAlvos.some(id => leiGid(id) === topo.id)) cls.push('lei-grifo-sel');
        // O emoji do marcador aparece no começo do trecho marcado (só no 1º pedaço, não em cada fatia).
        const mIni = cobrindo.filter(g => g.ini === a && leiEstiloDe(g).m && leiMarc(leiEstiloDe(g).m)).pop();
        const mc = mIni ? leiMarc(leiEstiloDe(mIni).m) : null;
        const badge = mc ? `<span class="lei-marc" title="${escaparHtml(mc.n)}" aria-label="${escaparHtml(mc.n)}">${escaparHtml(mc.e)}</span>` : '';
        html += `<mark class="${cls.join(' ')}" data-gid="${escaparHtml(topo.id)}" onclick="leiToqueGrifo(this.dataset.gid)">${badge}${parte}</mark>`;
    }
    return html;
}

function leiHtmlArtigo(artId) {
    const itens = leiIdx.arts.get(artId);
    if (!itens) return '';
    const caput = itens[0];
    if (caput.revogado && !leiPrefs.revogados) return '';
    const porDisp = leiGrifosPorDisp();
    const corpo = itens.map(it => {
        if (it.revogado && !leiPrefs.revogados) return '';
        const notas = ((leiPrefs.notasLeg || it.revogado) && it.notas && it.notas.length)
            ? `<span class="lei-notas-leg"> (${escaparHtml(it.notas.join('; '))})</span>` : '';
        return `<p class="lei-disp lei-k-${it.k} lei-nivel-${it.nivel || 0}${it.revogado ? ' lei-revogado' : ''}" data-id="${escaparHtml(it.id)}"><span class="lei-txt">${leiTextoComGrifos(it, porDisp.get(it.id))}</span>${notas}</p>`;
    }).join('');
    const alt = leiMeus.alteracoes && leiMeus.alteracoes[artId];
    const aviso = alt ? `<div class="lei-alerta">⚠ Este artigo foi ${escaparHtml(({ alterado: 'alterado', incluido: 'incluído', revogado: 'revogado', removido: 'removido' })[alt.tipo] || 'alterado')} em ${leiFormatarData(alt.em)}, depois dos seus grifos/anotações. Confira se ainda fazem sentido.</div>` : '';
    // Embaixo do artigo aparece SÓ a anotação do artigo inteiro. As anotações de trechos do texto
    // ficam no próprio grifo: aparecem no balão ao passar o mouse (ou tocar) em cima do trecho.
    const notaArt = leiHtmlNotaArtigo(artId);
    const painelNotas = notaArt ? `<div class="lei-anotacoes">${notaArt}</div>` : '';
    const orfaos = leiMeus.grifos.filter(g => g.orfao && g.dispId.split('.')[0] === artId)
        .map(g => `<div class="lei-orfao">Grifo que não existe mais no texto: “${escaparHtml(g.trecho)}” <button type="button" class="btn-secundario" data-gid="${escaparHtml(g.id)}" onclick="leiRemoverGrifo(this.dataset.gid)">Remover</button></div>`).join('');
    return `
        <div class="lei-art${leiParei && leiParei.artId === artId ? ' lei-art-parei' : ''}" id="lei-art-${escaparHtml(artId)}" data-art="${escaparHtml(artId)}">
            ${aviso}
            ${caput.rubrica ? `<div class="lei-rubrica">${escaparHtml(caput.rubrica)}</div>` : ''}
            ${corpo}
            ${orfaos}
            ${painelNotas}
            <div class="lei-art-acoes"><button type="button" class="btn-secundario" onclick="leiAbrirNota(this.closest('.lei-art').dataset.art)">📝 ${leiNotaDoArt(artId) ? 'Editar anotação' : 'Anotar'}</button>
                <button type="button" class="btn-secundario lei-parei-btn${leiParei && leiParei.artId === artId ? ' ativo' : ''}" onclick="leiMarcarParei(this.closest('.lei-art').dataset.art)" title="${leiParei && leiParei.artId === artId ? 'Você parou aqui (toque para tirar a marca)' : 'Marcar que você parou a leitura neste artigo'}">🔖 ${leiParei && leiParei.artId === artId ? 'Parei aqui' : 'Marcar onde parei'}</button></div>
            <div class="lei-nota-area"></div>
        </div>`;
}

// Uma nota do artigo inteiro, no formato de item do painel "Anotações".
function leiHtmlNotaArtigo(artId) {
    const n = leiNotaDoArt(artId);
    if (!n) return '';
    return `<div class="lei-nota"><div class="lei-nota-titulo">📝 Sobre o artigo todo</div><div class="lei-nota-texto">${leiNotaParaHtml(n.texto)}</div></div>`;
}

function leiAlternarAnotacoes(artId) {
    if (leiAnotAbertas.has(artId)) leiAnotAbertas.delete(artId); else leiAnotAbertas.add(artId);
    leiAtualizarArtigosDe([artId]);
}

// ---------- Editor de texto das anotações (negrito, itálico, listas...) ----------
// As anotações (do artigo, do trecho e do marcador) guardam HTML simples. Só estas tags sobrevivem, sem
// atributos; o que vier de fora (colar, dado antigo, servidor) passa por aqui antes de ir à tela.
const LEI_NOTA_TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 's', STRIKE: 's', DEL: 's', P: 'p', DIV: 'div', UL: 'ul', OL: 'ol', LI: 'li' };
function leiNotaSanitizar(html) {
    // DOMParser cria um documento "morto": nada executa enquanto lemos o conteúdo.
    const corpo = new DOMParser().parseFromString('<body>' + String(html || '') + '</body>', 'text/html').body;
    const sai = (no) => {
        let out = '';
        no.childNodes.forEach(f => {
            if (f.nodeType === 3) { out += escaparHtml(f.nodeValue); return; }
            if (f.nodeType !== 1 || f.tagName === 'SCRIPT' || f.tagName === 'STYLE') return;
            if (f.tagName === 'BR') { out += '<br>'; return; }
            const t = LEI_NOTA_TAGS[f.tagName];
            const dentro = sai(f);
            out += t ? `<${t}>${dentro}</${t}>` : dentro;
        });
        return out;
    };
    return sai(corpo);
}
// Anotação antiga era texto puro: mostra com as quebras de linha. A nova é HTML (tem alguma tag permitida).
function leiNotaParaHtml(valor) {
    const s = String(valor || '');
    if (/<\/?(?:b|strong|i|em|u|s|strike|del|p|div|ul|ol|li)>|<br\s*\/?>/i.test(s)) return leiNotaSanitizar(s);
    return escaparHtml(s).replace(/\n/g, '<br>');
}
// Barra de formatação + campo editável. Os botões usam mousedown com preventDefault para o campo NÃO perder
// o foco (nem a seleção) ao tocar neles — é o mesmo cuidado do editor de flashcards.
function leiHtmlEditorNota(id, valor, placeholder) {
    const bt = (cmd, rot, dica) => `<button type="button" data-cmd="${cmd}" title="${dica}" aria-label="${dica}" onmousedown="event.preventDefault()" onclick="leiNotaFormatar(this.dataset.cmd)">${rot}</button>`;
    return `<div class="lei-nota-ferr">
            ${bt('bold', '<b>N</b>', 'Negrito (Ctrl+B)')}${bt('italic', '<i>I</i>', 'Itálico (Ctrl+I)')}${bt('underline', '<u>S</u>', 'Sublinhado (Ctrl+U)')}${bt('strikeThrough', '<s>T</s>', 'Tachado')}
            ${bt('insertUnorderedList', '• Lista', 'Lista com marcadores')}${bt('insertOrderedList', '1. Lista', 'Lista numerada')}${bt('removeFormat', '✕ Limpar', 'Tirar a formatação do trecho selecionado')}
        </div>
        <div id="${id}" class="lei-nota-editor" contenteditable="true" role="textbox" aria-multiline="true" data-placeholder="${escaparHtml(placeholder)}">${leiNotaParaHtml(valor)}</div>`;
}
function leiNotaFormatar(cmd) {
    document.execCommand(cmd, false, null);
}
// Colar sempre como texto simples: não traz fonte, cor e fundo de outro site/documento.
function leiNotaPrepararEditor(id) {
    const el = document.getElementById(id);
    if (!el || el.dataset.pronto) return el;
    el.dataset.pronto = '1';
    el.addEventListener('paste', (e) => {
        e.preventDefault();
        const t = (e.clipboardData || window.clipboardData).getData('text/plain');
        document.execCommand('insertText', false, t);
    });
    return el;
}
// Conteúdo do editor já limpo; '' se estiver vazio. Devolve null se passar do limite de caracteres.
function leiNotaLer(id, max) {
    const el = document.getElementById(id);
    if (!el) return '';
    const limpo = leiNotaSanitizar(el.innerHTML).replace(/^(?:<br>|\s)+|(?:<br>|\s)+$/g, '');
    if (!el.textContent.trim() && !/<li>/.test(limpo)) return '';
    if (el.textContent.length > max) { alert(`A anotação passou de ${max} caracteres. Encurte um pouco.`); return null; }
    return limpo;
}

// ---------- Anotações ----------

function leiAbrirNota(artId) {
    const caixa = document.getElementById('lei-art-' + artId);
    if (!caixa) return;
    const area = caixa.querySelector('.lei-nota-area');
    const n = leiNotaDoArt(artId);
    area.innerHTML = `
        <div class="lei-nota lei-nota-edicao">
            ${leiHtmlEditorNota('lei-nota-texto', n ? n.texto : '', 'Escreva sua anotação para este artigo...')}
            <div class="modal-actions">
                <button type="button" class="btn-cancelar" onclick="leiCancelarNota(this.closest('.lei-art').dataset.art)">Cancelar</button>
                <button type="button" onclick="leiSalvarNota(this.closest('.lei-art').dataset.art)">Salvar</button>
            </div>
        </div>`;
    leiEsconderBarra();
    const ta = leiNotaPrepararEditor('lei-nota-texto');
    if (ta) ta.focus();
    // Leva o editor (com a barra de formatação em cima) para o alto da tela, antes de o teclado ocupar a metade de baixo.
    const caixaEd = area.querySelector('.lei-nota-edicao');
    if (caixaEd && caixaEd.scrollIntoView) caixaEd.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function leiCancelarNota(artId) {
    const caixa = document.getElementById('lei-art-' + artId);
    if (caixa) caixa.querySelector('.lei-nota-area').innerHTML = '';
}

async function leiSalvarNota(artId) {
    if (!document.getElementById('lei-nota-texto')) return;
    const texto = leiNotaLer('lei-nota-texto', 5000);
    if (texto === null) return;
    try {
        const res = await fetch(`/api/leis/${encodeURIComponent(leiAberta)}/notas`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dispId: artId, texto })
        });
        const dados = await res.json();
        if (!res.ok || !dados.success) throw new Error(dados.error || 'Falha ao salvar');
    } catch (err) {
        return alert('Não foi possível salvar a anotação agora. Tente de novo.');
    }
    leiMeus.notas = leiMeus.notas.filter(n => n.dispId !== artId);
    if (texto) leiMeus.notas.push({ dispId: artId, texto, atualizadoEm: new Date().toISOString() });
    leiAnotAbertas.add(artId);
    const caixa = document.getElementById('lei-art-' + artId);
    if (caixa) caixa.outerHTML = leiHtmlArtigo(artId);
}

// ---------- Grifos (marca-texto) e anotação de trecho ----------
// A barra inferior tem 3 modos: 'selecao' (grifar/anotar o trecho selecionado),
// 'grifo' (tocou num grifo: remover/anotar) e 'nota' (editor de texto).
// No celular, tocar num botão da barra faz o navegador soltar a seleção ANTES do
// clique chegar; por isso a seleção fica guardada em leiSelecaoPendente e a barra
// só some depois de um atraso — e esse atraso é cancelado quando a pessoa toca nela.


// ---------- Botões e barras ----------

function leiEstadoFerr() {
    const alvos = leiAlvosObjs();
    return alvos.length ? leiEstiloDe(alvos[0]) : { f: 0, c: 0, b: 0, i: 0, u: 0, s: 0, m: 0 };
}

function leiBotaoFerr(id) {
    const e = leiEstadoFerr();
    const mk = id.match(/^m(\d)$/);
    if (mk && !leiMarc(mk[1])) return '';   // marcador que não existe (removido ou ainda não criado)
    let cls = 'lei-ferr', conteudo = '', ativo = false, desabilitado = false, nome = leiNomeFerr(id);
    const m = id.match(/^([fc])(\d)$/);
    if (m) {
        const n = Number(m[2]);
        if (m[1] === 'f') { cls += ` lei-ferr-cor lei-f-${n}`; ativo = e.f === n; conteudo = ativo ? '✓' : ''; }
        else { cls += ' lei-ferr-letra'; ativo = e.c === n; conteudo = `<span class="lei-c-${n}">A</span>`; }
    } else if (mk) { conteudo = escaparHtml(leiMarc(mk[1]).e); ativo = e.m === Number(mk[1]); }
    else if (id === 'b') { conteudo = '<b>N</b>'; ativo = !!e.b; }
    else if (id === 'i') { conteudo = '<i>I</i>'; ativo = !!e.i; }
    else if (id === 'u') { conteudo = `<span class="lei-u${e.u || 1}">S</span>`; ativo = !!e.u; if (e.u) nome = `Sublinhado ${LEI_NOMES_SUBLINHADO[e.u]} (toque para mudar)`; }
    else if (id === 's') { conteudo = '<s>T</s>'; ativo = !!e.s; }
    else if (id === 'a') { conteudo = '<span class="lei-ferr-aa">AA</span>'; ativo = !!e.a; }
    else if (id === 'nota') { conteudo = '📝'; ativo = leiAlvosObjs().some(g => g.nota); }
    else if (id === 'pincel') { conteudo = '🖌'; ativo = !!leiPincel; }
    else if (id === 'desfazer') { conteudo = '↶'; desabilitado = !leiHist.desfazer.length; }
    else if (id === 'refazer') { conteudo = '↷'; desabilitado = !leiHist.refazer.length; }
    else if (id === 'remover') conteudo = '🗑';
    return `<button type="button" class="${cls}${ativo ? ' ativo' : ''}" data-ferr="${id}" title="${escaparHtml(nome)}" aria-label="${escaparHtml(nome)}" aria-pressed="${ativo}" ${desabilitado ? 'disabled' : ''} onmousedown="event.preventDefault()" onclick="leiFerr(this.dataset.ferr)">${conteudo}</button>`;
}

function leiDicaAtual() {
    if (leiDicaTexto) return leiDicaTexto;
    if (leiPincel) return 'Pincel ativo: selecione o trecho e toque em 🖌 para aplicar o formato copiado.';
    const n = leiAlvosObjs().length;
    if (n) return `Editando ${n} trecho${n > 1 ? 's' : ''} grifado${n > 1 ? 's' : ''}. Toque numa ferramenta para ligar ou desligar.`;
    if (leiSelecaoPendente) return 'Trecho selecionado: escolha uma ferramenta.';
    return 'Selecione um trecho do texto, ou toque num grifo, e use as ferramentas.';
}

// Prévia visual de uma ferramenta (mesmo desenho do botão real, mas sem ação) para a tela de personalizar.
function leiPreviaFerr(id) {
    const mk = id.match(/^m(\d)$/);
    if (mk) { const m = leiMarc(mk[1]); return m ? escaparHtml(m.e) : ''; }
    const m = id.match(/^([fc])(\d)$/);
    if (m) return m[1] === 'f' ? `<span class="lei-cfg-bolinha lei-f-${m[2]}"></span>` : `<span class="lei-cfg-letra lei-c-${m[2]}">A</span>`;
    const mapa = { b: '<b>N</b>', i: '<i>I</i>', u: '<span class="lei-u1">S</span>', s: '<s>T</s>', a: '<span class="lei-ferr-aa">AA</span>', nota: '📝', pincel: '🖌', desfazer: '↶', refazer: '↷', remover: '🗑' };
    return mapa[id] || '';
}
// Nome curto para caber no cartão (tira o que vem entre parênteses e o prefixo repetido do grupo).
function leiNomeCurtoFerr(id) {
    const mk = id.match(/^m(\d)$/);
    if (mk) { const m = leiMarc(mk[1]); return m ? (m.n || 'Marcador') : ''; }
    const m = id.match(/^([fc])(\d)$/);
    if (m) return m[1] === 'f' ? LEI_NOMES_FUNDO[+m[2]] : LEI_NOMES_LETRA[+m[2]];
    return leiNomeFerr(id).replace(/\s*\(.*\)/, '').replace('Pincel de formatação', 'Pincel').replace('Remover formatação', 'Remover');
}
// Cada ferramenta é um cartão que liga/desliga ao toque (marcado = aparece na barra rápida).
function leiRapidaToggle(id) {
    leiRapidaAlternar(id, !leiRapida().includes(id));
    leiRefazerConfig();
}
function leiRefazerConfig() {
    if (leiBarraModo === 'config') leiMostrarBarra('config'); else leiAtualizarFerramentas();
}
function leiHtmlConfig() {
    const rapida = leiRapida();
    return `<div class="lei-config">
        <div class="lei-config-titulo"><strong>Barra rápida</strong><span>Toque nas ferramentas que você quer ver ao selecionar um trecho. Marcadas: <b>${rapida.length}</b>.</span></div>
        ${LEI_GRUPOS_FERR.map(g => ({ ...g, ids: g.ids.filter(id => !/^m\d$/.test(id) || leiMarc(id.slice(1))) })).filter(g => g.ids.length).map(g => `<div class="lei-config-grupo"><div class="lei-config-rotulo">${g.nome}</div><div class="lei-cfg-grade">${g.ids.map(id => {
            const on = rapida.includes(id);
            return `<button type="button" class="lei-cfg-chip${on ? ' on' : ''}" data-ferr="${id}" role="switch" aria-checked="${on}" aria-label="${escaparHtml(leiNomeFerr(id))}" onmousedown="event.preventDefault()" onclick="leiRapidaToggle(this.dataset.ferr)"><span class="lei-cfg-previa">${leiPreviaFerr(id)}</span><span class="lei-cfg-nome">${escaparHtml(leiNomeCurtoFerr(id))}</span>${on ? '<span class="lei-cfg-ok">✓</span>' : ''}</button>`;
        }).join('')}</div></div>`).join('')}
        ${leiHtmlMarcadoresEditor()}
        <button type="button" class="btn-secundario" onclick="leiRapidaPadrao()">Restaurar padrão</button>
    </div>`;
}

// Barra completa: fica no topo da lei (recolhível). Atua no trecho selecionado ou no grifo tocado.
function leiHtmlFita() {
    const aberta = leiPrefs.fita !== false;
    const corpo = aberta ? `
        <div class="lei-fita-grupos">${LEI_GRUPOS_FERR.filter(g => g.ids.some(id => !/^m\d$/.test(id) || leiMarc(id.slice(1)))).map(g => `<div class="lei-fita-grupo"><span class="lei-fita-rotulo">${g.nome}</span><div class="lei-fita-botoes">${g.ids.map(leiBotaoFerr).join('')}</div></div>`).join('')}</div>
        <div class="lei-fita-dica">${escaparHtml(leiDicaAtual())}</div>
        <button type="button" class="btn-secundario lei-fita-config-btn" onclick="leiAlternarConfig()">⚙ ${leiConfigAberta ? 'Fechar' : 'Escolher as ferramentas da barra rápida'}</button>
        ${leiConfigAberta ? leiHtmlConfig() : ''}
        <button type="button" class="btn-secundario lei-fita-config-btn" onclick="leiAlternarLimpar()">🧹 ${leiLimparAberto ? 'Fechar a limpeza' : 'Limpar formatações, anotações ou tudo…'}</button>
        ${leiLimparAberto ? leiHtmlLimpar() : ''}` : '';
    return `<div class="lei-fita" id="lei-fita" onpointerdown="leiBarraTocada()">
        <button type="button" class="lei-fita-titulo" onclick="leiAlternarFita()"><span class="lei-seta">${aberta ? '▾' : '▸'}</span> 🎨 Ferramentas de edição</button>${corpo}</div>`;
}

// Barra rápida (flutuante): só as ferramentas escolhidas em ⚙.
function leiHtmlRapida() {
    const ids = leiRapida();
    return `${leiDicaTexto ? `<span class="lei-barra-dica">${escaparHtml(leiDicaTexto)}</span>` : ''}
        ${ids.length ? ids.map(leiBotaoFerr).join('') : '<span class="lei-barra-rotulo">Nenhuma ferramenta escolhida</span>'}
        ${leiPincel && leiSelecaoPendente ? '<button type="button" class="btn-secundario" onclick="leiFerr(\'pincel\')">🖌 Aplicar formato</button>' : ''}
        <button type="button" class="btn-secundario lei-personalizar" onclick="leiBarraConfig()" aria-label="Personalizar as ferramentas desta barra" title="Personalizar: escolher as ferramentas desta barra">✏️</button>
        <button type="button" class="btn-secundario" onclick="leiEsconderBarra()" aria-label="Fechar" title="Fechar">✕</button>`;
}

function leiBarraVisivel() {
    const b = document.getElementById('lei-barra');
    return !!b && b.style.display !== 'none';
}

function leiAtualizarFerramentas() {
    const f = document.getElementById('lei-fita');
    if (f) f.outerHTML = leiHtmlFita();
    const b = document.getElementById('lei-barra');
    if (b && b.style.display !== 'none' && leiBarraModo === 'ferr') { b.innerHTML = leiHtmlRapida(); leiPosicionarBarra(); }   // o tamanho pode ter mudado
}

function leiDica(msg) {
    leiDicaTexto = msg;
    leiAtualizarFerramentas();
    clearTimeout(leiDicaTimer);
    leiDicaTimer = setTimeout(() => { leiDicaTexto = ''; leiAtualizarFerramentas(); }, 4500);
}

function leiAlternarFita() {
    leiPrefs.fita = leiPrefs.fita === false;
    leiSalvarPrefs();
    leiAtualizarFerramentas();
}
// ---- Limpar (formatações / anotações / tudo) no trecho, no capítulo ou na lei inteira ----
function leiAlternarLimpar() {
    leiLimparAberto = !leiLimparAberto;
    const box = document.getElementById('lei-limpar-box');
    if (box) box.innerHTML = leiLimparAberto ? leiHtmlLimpar() : '';
    leiAtualizarFerramentas();
}
function leiHtmlLimpar() {
    const t = leiTrechoAberto && leiIdx.porId.get(leiTrechoAberto);
    const caps = [];
    for (const b of leiIdx.blocos) if (b.capId !== 'bloco-inicial' && !caps.some(c => c.id === b.capId)) caps.push({ id: b.capId, rot: b.rot, nome: b.nome });
    const opcoes = [];
    if (t) { opcoes.push(['trecho', `Só este trecho (${leiTituloTrecho(t)})`]); if (t.capId !== 'bloco-inicial') opcoes.push([`cap:${t.capId}`, `Este capítulo (${t.rot})`]); }
    else caps.forEach(c => opcoes.push([`cap:${c.id}`, `Capítulo: ${c.rot}${c.nome ? ' — ' + c.nome : ''}`]));
    opcoes.push(['lei', 'A lei inteira']);
    return `<div class="lei-limpar">
        <div class="lei-config-titulo"><strong>Limpar</strong><span>Escolha o quê e onde. Isso <b>não dá para desfazer</b>.</span></div>
        <label>O quê<select id="lei-limpar-o"><option value="formatacao">Só as formatações (cores, negrito, marcadores…)</option><option value="anotacoes">Só as anotações (comentários, anotações de marcador e de artigo)</option><option value="tudo">Tudo (formatações e anotações)</option></select></label>
        <label>Onde<select id="lei-limpar-esc">${opcoes.map(([v, n]) => `<option value="${escaparHtml(v)}">${escaparHtml(n)}</option>`).join('')}</select></label>
        <button type="button" class="lei-limpar-btn" onclick="leiLimparExecutar()">🧹 Limpar</button>
    </div>`;
}
async function leiLimparExecutar() {
    const o = document.getElementById('lei-limpar-o').value, esc = document.getElementById('lei-limpar-esc').value;
    let arts = null, onde = 'na lei inteira';
    if (esc === 'trecho') { const t = leiIdx.porId.get(leiTrechoAberto); arts = t ? t.artIds : []; onde = 'neste trecho'; }
    else if (esc.startsWith('cap:')) { const id = esc.slice(4); arts = leiIdx.blocos.filter(b => b.capId === id).flatMap(b => b.artIds); onde = 'neste capítulo'; }
    const set = arts ? new Set(arts) : null;
    const dentro = (dispId) => !set || set.has(String(dispId).split('.')[0]);
    const gs = leiMeus.grifos.filter(g => dentro(g.dispId)), ns = leiMeus.notas.filter(n => dentro(n.dispId));
    const qtd = o === 'formatacao' ? gs.filter(g => Object.keys(leiLimpoEst(leiEstiloDe(g))).length).length
        : o === 'anotacoes' ? gs.filter(g => g.nota || g.notaM).length + ns.length : gs.length + ns.length;
    if (!qtd) return leiDica('Não há nada para limpar aí.');
    const oque = { formatacao: 'as formatações', anotacoes: 'as anotações', tudo: 'TUDO (formatações e anotações)' }[o];
    if (typeof confirm === 'function' && !confirm(`Limpar ${oque} ${onde}? Isso mexe em ${qtd} item(ns) e NÃO dá para desfazer.`)) return;
    try {
        await leiApi(`/api/leis/${encodeURIComponent(leiAberta)}/limpar`, 'POST', arts ? { o, escopo: 'arts', arts } : { o, escopo: 'lei' });
        const r = await fetch(`/api/leis/${encodeURIComponent(leiAberta)}/meus`);
        const d = await r.json();
        if (r.ok && d.success) leiMeus = d;
    } catch (err) { return leiAvisarErro(err); }
    leiHist = { desfazer: [], refazer: [] }; leiAlvos = [];   // os ids dos grifos mudaram: o histórico não vale mais
    leiLimparAberto = false;
    renderizarLei();
}

function leiAlternarConfig() { leiConfigAberta = !leiConfigAberta; leiAtualizarFerramentas(); }
function leiRapidaAlternar(id, ligado) {
    const atual = leiRapida().filter(x => x !== id);
    if (ligado) atual.push(id);
    leiPrefs.rapida = LEI_TODAS_FERR.filter(x => atual.includes(x));   // mantém a ordem da barra completa
    leiSalvarPrefs();
}
function leiRapidaPadrao() {
    leiPrefs.rapida = LEI_RAPIDA_PADRAO.slice();
    leiSalvarPrefs();
    if (leiBarraModo === 'config') leiMostrarBarra('config'); else leiAtualizarFerramentas();
}
function leiBarraConfig() { leiMostrarBarra('config'); }
function leiBarraVoltar() { leiNotaModo = null; leiMostrarBarra('ferr'); }

function leiEsconderBarra() {
    clearTimeout(leiHideTimer);
    const b = document.getElementById('lei-barra');
    if (b) b.style.display = 'none';
    leiEsconderBalao();
    const tinhaAlvos = leiAlvos.length > 0;
    leiSelecaoPendente = null;
    leiAlvos = [];
    leiNotaModo = null;
    leiBarraModo = 'ferr';
    leiAtualizarFerramentas();
    if (tinhaAlvos && leiIdx) document.querySelectorAll('.lei-grifo-sel').forEach(el => el.classList.remove('lei-grifo-sel'));
}

function leiBarraTocada() { clearTimeout(leiHideTimer); }

// Converte a seleção do navegador em [{dispId, ini, fim}] (um por dispositivo tocado).
function leiLerSelecao() {
    const sel = window.getSelection();
    const area = document.getElementById('lei-leitura');
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !area) return null;
    const range = sel.getRangeAt(0);
    if (!area.contains(range.commonAncestorContainer)) return null;
    const trechos = [];
    area.querySelectorAll('.lei-disp').forEach(p => {
        if (!range.intersectsNode(p)) return;
        const txt = p.querySelector('.lei-txt');
        if (!txt) return;
        const total = txt.textContent.length;
        let ini = 0, fim = total;
        if (txt.contains(range.startContainer)) {
            const r = document.createRange(); r.selectNodeContents(txt); r.setEnd(range.startContainer, range.startOffset);
            ini = r.toString().length;
        }
        if (txt.contains(range.endContainer)) {
            const r = document.createRange(); r.selectNodeContents(txt); r.setEnd(range.endContainer, range.endOffset);
            fim = r.toString().length;
        }
        const t = txt.textContent;
        while (ini < fim && /\s/.test(t[ini])) ini++;
        while (fim > ini && /\s/.test(t[fim - 1])) fim--;
        if (fim > ini) trechos.push({ dispId: p.dataset.id, ini, fim });
    });
    return trechos.length ? trechos : null;
}


function leiAoMudarSelecao() {
    if (viewAtual !== 'leis') return;
    clearTimeout(leiSelTimer);
    leiSelTimer = setTimeout(() => {
        // Escrevendo uma anotação, ou escolhendo ferramentas: a seleção some sozinha ao focar; não mexe na barra.
        if (leiNotaModo || leiBarraModo === 'config') return;
        const trechos = leiLerSelecao();
        if (!trechos) {
            if (leiAlvos.length) return;   // grifo em edição continua até fechar (✕)
            if (leiBarraVisivel() || leiSelecaoPendente) {
                // Sem seleção: some em ~1,5s (dá tempo de o toque num botão chegar).
                clearTimeout(leiHideTimer);
                leiHideTimer = setTimeout(leiEsconderBarra, 1500);
            }
            return;
        }
        clearTimeout(leiHideTimer);
        const tinhaAlvos = leiAlvos.length > 0;
        leiAlvos = [];                       // a nova seleção assume o lugar do grifo que estava em edição
        leiSelecaoPendente = trechos;
        const sel = window.getSelection();
        leiAncora = sel && sel.rangeCount ? leiAncoraDeRect(sel.getRangeAt(0).getBoundingClientRect()) : null;
        leiMostrarBarra('ferr');
        leiAtualizarFerramentas();
        leiMostrarBalao(leiGrifosComNotaEm(trechos));   // selecionou texto que já tem anotação: mostra o balão
        if (tinhaAlvos) document.querySelectorAll('.lei-grifo-sel').forEach(el => el.classList.remove('lei-grifo-sel'));
    }, 200);
}

function leiMostrarBarra(modo) {
    let b = document.getElementById('lei-barra');
    if (!b) {
        b = document.createElement('div');
        b.id = 'lei-barra';
        b.addEventListener('pointerdown', leiBarraTocada);   // cancela o "sumir" ao tocar na barra
        document.body.appendChild(b);
    }
    leiBarraModo = modo;
    // Ferramentas: barrinha flutuante logo acima do trecho (como o mini menu do Word). Comentário e
    // escolha de ferramentas usam uma faixa no TOPO da tela (não embaixo): no Android o Chrome abre a
    // folha "Pesquisar no Google" no rodapé ao selecionar, e o topo também não briga com o teclado.
    // O comentário agora é um pop-up flutuante junto ao trecho (dá para ler e comentar ao mesmo tempo);
    // só a escolha de ferramentas continua na faixa do topo.
    const flutuante = modo === 'ferr' || modo === 'nota';
    b.className = flutuante ? `lei-barra lei-barra-flut${modo === 'nota' ? ' lei-barra-pop' : ''}` : 'lei-barra';
    if (flutuante) Object.assign(b.style, { top: '0px', left: '0px', right: 'auto', bottom: 'auto', zIndex: '200', borderTop: '', borderBottom: '', paddingTop: '', paddingBottom: '' });
    else Object.assign(b.style, { top: '0', left: '0', right: '0', bottom: 'auto', zIndex: '200', borderTop: '0', borderBottom: '1px solid var(--border)', paddingTop: 'calc(10px + env(safe-area-inset-top, 0px))', paddingBottom: '10px' });
    if (modo === 'ferr') {
        b.innerHTML = leiHtmlRapida();
    } else if (modo === 'config') {
        b.innerHTML = `<div class="lei-barra-config">${leiHtmlConfig()}<button type="button" onclick="leiBarraVoltar()">Pronto</button></div>`;
    } else {
        const g = leiNotaModo && leiNotaModo.tipo === 'editar' ? leiGrifoPorId(leiNotaModo.gid) : null;
        const marc = g && leiNotaModo.campo === 'marc' ? leiMarc(leiEstiloDe(g).m) : null;
        const citado = g ? g.trecho : (leiSelecaoPendente || []).map(t => leiTrechoTexto(t)).join(' … ');
        b.innerHTML = `<div class="lei-barra-nota">
            ${marc ? `<div class="lei-barra-titulo">${escaparHtml(marc.e)} Anotação do marcador “${escaparHtml(marc.n)}”</div>` : ''}
            <div class="lei-barra-citacao">“${escaparHtml(citado.length > 140 ? citado.slice(0, 140) + '…' : citado)}”</div>
            ${leiHtmlEditorNota('lei-barra-nota-texto', g ? (marc ? (g.notaM || '') : (g.nota || '')) : '', marc ? 'Ex.: caiu na prova da banca X, ano Y...' : 'Seu comentário sobre este trecho...')}
            <div class="modal-actions">
                <button type="button" class="btn-cancelar" onclick="leiBarraVoltar()">${marc ? 'Pular' : 'Cancelar'}</button>
                <button type="button" onclick="leiSalvarNotaTrecho()">Salvar</button>
            </div>
        </div>`;
    }
    b.style.display = 'flex';
    if (modo === 'nota') leiEsconderBalao();
    if (flutuante) leiPosicionarBarra(); else leiEsconderBalao();
}

// ---------- Posição da barra e do balão junto ao trecho ----------
// A âncora (retângulo do trecho) é guardada em coordenadas da PÁGINA, para a barra acompanhar a rolagem.
let leiAncora = null;
let leiRepos = null;

// Com o tamanho do texto alterado (zoom do app) as medidas do navegador deixam de bater com a
// posição fixa; nesse caso a barra cai no topo da tela, que funciona sempre.
const leiZoomAtivo = () => {
    try { return Number(getComputedStyle(document.documentElement).zoom || 1) !== 1; } catch (err) { return false; }
};
function leiAncoraDeRect(r) {
    if (!r || (!r.width && !r.height) || leiZoomAtivo()) return null;
    return { top: r.top + window.scrollY, bottom: r.bottom + window.scrollY, left: r.left + window.scrollX, right: r.right + window.scrollX };
}
function leiAncoraNaTela() {
    if (!leiAncora) return null;
    return { top: leiAncora.top - window.scrollY, bottom: leiAncora.bottom - window.scrollY, left: leiAncora.left - window.scrollX, right: leiAncora.right - window.scrollX };
}
function leiPosicionarBarra() {
    const b = document.getElementById('lei-barra');
    if (!b || (leiBarraModo !== 'ferr' && leiBarraModo !== 'nota') || b.style.display === 'none') return;
    const a = leiAncoraNaTela();
    const W = window.innerWidth || 360;
    const H = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 640;   // com o teclado aberto, só a parte visível
    const w = b.offsetWidth || 300, h = b.offsetHeight || 48;
    let top, left;
    if (!a || a.bottom < 0 || a.top > H) { top = 8; left = (W - w) / 2; }       // trecho fora da tela: topo
    else {
        left = (a.left + a.right) / 2 - w / 2;
        // ABAIXO do trecho: o menu que o navegador/aparelho abre ao selecionar (Copiar, Pesquisar...)
        // fica em cima. No toque, desce mais um pouco para não cobrir as alças da seleção.
        const toque = leiBarraModo === 'ferr' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;   // o pop-up de comentário não precisa fugir das alças
        top = a.bottom + (toque ? 40 : 12);
        if (top + h > H - 8) top = a.top - h - (toque ? 8 : 12);                // sem espaço embaixo: em cima
    }
    // Escrevendo uma anotação: o painel fica sempre no TOPO da parte visível da tela (a citação do trecho
    // continua nele). Embaixo, o teclado do celular cobria a barra de formatação e os botões Salvar/Cancelar.
    if (leiBarraModo === 'nota') { top = ((window.visualViewport && window.visualViewport.offsetTop) || 0) + 8; left = (W - w) / 2; }
    b.style.left = Math.max(8, Math.min(left, W - w - 8)) + 'px';
    b.style.top = Math.max(8, top) + 'px';
    leiPosicionarBalao();
}
function leiReposicionar() {
    if (leiRepos) return;
    if (leiBalaoHover) leiEsconderBalao();   // balão de mouse em cima: a posição ficou velha ao rolar
    leiRepos = setTimeout(() => { leiRepos = null; if (viewAtual === 'leis') { leiPosicionarBarra(); leiAtualizarProgresso(); } }, 50);
}

// ---------- Balão com a anotação do trecho ----------
let leiBalaoHover = false;            // balão aberto por mouse em cima (some quando o mouse sai)
let leiBalaoRect = null;
let leiBalaoTimer = null;
const leiTemMarc = (g) => !!(g && leiEstiloDe(g).m && leiMarc(leiEstiloDe(g).m));
function leiMostrarBalao(grifos, rectHover) {
    leiBalaoHover = !!rectHover; leiBalaoRect = rectHover || null;
    clearTimeout(leiBalaoTimer);
    const com = grifos.filter(g => g && (g.nota || g.notaM || leiTemMarc(g)));
    if (!com.length) return leiEsconderBalao();
    let el = document.getElementById('lei-balao');
    if (!el) {
        el = document.createElement('div');
        el.id = 'lei-balao';
        el.className = 'lei-balao';
        el.addEventListener('pointerdown', leiBarraTocada);
        el.addEventListener('mouseenter', () => clearTimeout(leiBalaoTimer));
        el.addEventListener('mouseleave', () => { if (leiBalaoHover) leiBalaoTimer = setTimeout(leiEsconderBalao, 250); });
        document.body.appendChild(el);
    }
    el.innerHTML = com.map(g => `<div class="lei-balao-item">
            ${com.length > 1 ? `<div class="lei-balao-trecho">“${escaparHtml(g.trecho.length > 60 ? g.trecho.slice(0, 60) + '…' : g.trecho)}”</div>` : ''}
            ${g.nota ? `<div class="lei-balao-texto">${leiNotaParaHtml(g.nota)}</div>
            <button type="button" class="lei-balao-editar" data-gid="${escaparHtml(g.id)}" onclick="leiEditarNotaDoGrifo(this.dataset.gid)">Editar</button>` : ''}
            ${!g.notaM && leiTemMarc(g) ? `<button type="button" class="lei-balao-editar" data-gid="${escaparHtml(g.id)}" onclick="leiEditarNotaMarcDoGrifo(this.dataset.gid)">✍️ Anotar em ${escaparHtml(leiMarc(leiEstiloDe(g).m).e + ' ' + leiMarc(leiEstiloDe(g).m).n)}</button>` : ''}
            ${g.notaM ? `<div class="lei-balao-marc"><strong>${leiMarc(leiEstiloDe(g).m) ? escaparHtml(leiMarc(leiEstiloDe(g).m).e + ' ' + leiMarc(leiEstiloDe(g).m).n) : 'Marcador'}:</strong> ${leiNotaParaHtml(g.notaM)}</div>
            <button type="button" class="lei-balao-editar" data-gid="${escaparHtml(g.id)}" onclick="leiEditarNotaMarcDoGrifo(this.dataset.gid)">Editar</button>` : ''}
        </div>`).join('') + '<button type="button" class="lei-balao-fechar" onclick="leiEsconderBalao()" aria-label="Fechar">✕</button>';
    el.style.display = 'block';
    leiPosicionarBalao();
}
function leiEsconderBalao() {
    const el = document.getElementById('lei-balao');
    if (el) el.style.display = 'none';
}
function leiPosicionarBalao() {
    const el = document.getElementById('lei-balao');
    if (!el || el.style.display === 'none') return;
    const a = leiBalaoHover && leiBalaoRect ? leiBalaoRect : leiAncoraNaTela();
    const barra = document.getElementById('lei-barra');
    const W = window.innerWidth || 360, H = window.innerHeight || 640;
    const w = el.offsetWidth || 280, h = el.offsetHeight || 80;
    // Logo abaixo da barra de ferramentas (que está abaixo do trecho); sem barra, abaixo do trecho.
    // (Balão de mouse em cima fica colado no próprio trecho, ignorando a barra.)
    let top;
    if (!leiBalaoHover && barra && barra.style.display !== 'none' && leiBarraModo === 'ferr') top = (parseFloat(barra.style.top) || 0) + (barra.offsetHeight || 48) + 8;
    else top = a ? a.bottom + 8 : 70;
    if (top + h > H - 8) top = Math.max(8, (a ? a.top : H) - h - 8);              // sem espaço embaixo: acima do trecho
    el.style.top = top + 'px';
    el.style.left = Math.max(8, Math.min(a ? a.left : 8, W - w - 8)) + 'px';
}
// Grifos com anotação que a seleção atual encosta.
function leiGrifosComNotaEm(trechos) {
    return leiMeus.grifos.filter(g => (g.nota || g.notaM) && !g.orfao && trechos.some(t => t.dispId === g.dispId && g.ini < t.fim && g.fim > t.ini));
}

// Texto do trecho (para mostrar na citação), lido do que está na tela.
function leiTrechoTexto(t) {
    const it = leiDados && leiDados.itens.find(x => x.id === t.dispId);
    return it ? it.texto.slice(t.ini, t.fim) : '';
}

function leiAtualizarArtigosDe(dispIds) {
    [...new Set(dispIds.map(d => d.split('.')[0]))].forEach(a => {
        const caixa = document.getElementById('lei-art-' + a);
        if (caixa) caixa.outerHTML = leiHtmlArtigo(a);
    });
}

// ---------- Chamadas à API ----------

const leiUrlGrifos = () => `/api/leis/${encodeURIComponent(leiAberta)}/grifos`;

async function leiApi(url, metodo, corpo) {
    const res = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined });
    const dados = await res.json().catch(() => ({}));
    if (!res.ok || !dados.success) throw new Error(dados.error || 'Falha');
    return dados;
}
const leiAvisarErro = (err) => alert(err && err.message && err.message !== 'Failed to fetch' && err.message !== 'Falha' ? err.message : 'Não foi possível salvar agora. Tente de novo.');

async function leiCriarGrifos(trechos, est, nota) {
    const dados = await leiApi(leiUrlGrifos(), 'POST', { trechos, est, nota: nota || '' });
    leiMeus.grifos.push(...dados.grifos);
    return dados.grifos;
}

// ---------- Ferramentas ----------

// Depois de uma alteração o texto é "desselecionado" (some a seleção do navegador) e o balão da anotação fecha.
function leiDesselecionar() {
    try { const sel = window.getSelection(); if (sel && sel.removeAllRanges) sel.removeAllRanges(); } catch (err) { /* sem seleção */ }
    leiEsconderBalao();
}

// Cria grifo(s) a partir do trecho selecionado, já com o estilo da primeira ferramenta usada.
async function leiAplicarNovo(estilo, nota, exato) {
    const trechos = leiSelecaoPendente;
    if (!trechos) return;
    try {
        // Só entra o que a pessoa escolheu: negrito é só negrito, sem marca-texto amarelo escondido.
        const base = { f: 0, c: 0, b: 0, i: 0, u: 0, s: 0, a: 0, m: 0, ...estilo };
        const criados = await leiCriarGrifos(trechos, leiLimpoEst(base), nota);
        leiAlvos = criados.map(g => g.id);
        leiHistRegistrar({ tipo: 'criar', itens: criados.map(g => ({ gid: g.id, dispId: g.dispId, ini: g.ini, fim: g.fim, est: leiLimpoEst(leiEstiloDe(g)), nota: g.nota || '' })) });
        leiSelecaoPendente = null;
        leiNotaModo = null;
        leiDesselecionar();
        leiAtualizarArtigosDe(criados.map(g => g.dispId));
        if (leiBarraVisivel()) leiMostrarBarra('ferr');
        leiAtualizarFerramentas();
    } catch (err) { leiAvisarErro(err); }
}

// Liga/desliga/troca partes do estilo de grifos que já existem (ou limpa tudo).
async function leiMudarEstilo(alvos, mudanca, limpar) {
    const itens = alvos.map(g => ({
        gid: g.id,
        de: leiLimpoEst(leiEstiloDe(g)),
        para: limpar ? {} : leiLimpoEst({ ...leiEstiloDe(g), ...mudanca }),
        nota: g.nota || ''
    }));
    const apagar = itens.filter(it => !Object.keys(it.para).length && !it.nota);   // sem formato e sem comentário não sobra nada
    const manter = itens.filter(it => !apagar.includes(it));
    try {
        for (const it of manter) {
            await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(it.gid)}`, 'PATCH', { est: it.para });
            const g = leiGrifoPorId(it.gid);
            if (g) { g.est = it.para; g.cor = it.para.f && it.para.f <= 4 ? it.para.f : 0; }
        }
    } catch (err) { return leiAvisarErro(err); }
    if (manter.length) leiHistRegistrar({ tipo: 'estilo', itens: manter.map(({ gid, de, para }) => ({ gid, de, para })) });
    leiDesselecionar();
    leiAtualizarArtigosDe(alvos.map(g => g.dispId));
    if (apagar.length) return leiRemoverGrifos(apagar.map(it => it.gid));
    leiAtualizarFerramentas();
}

async function leiRemoverGrifos(gids) {
    const objs = gids.map(leiGrifoPorId).filter(Boolean);
    if (!objs.length) return;
    try {
        for (const g of objs) await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(g.id)}`, 'DELETE');
    } catch (err) { return leiAvisarErro(err); }
    leiMeus.grifos = leiMeus.grifos.filter(x => !objs.includes(x));
    // Grifo "órfão" (trecho que sumiu do texto) não dá para recriar, então não entra no desfazer.
    const recriaveis = objs.filter(g => !g.orfao);
    if (recriaveis.length) leiHistRegistrar({ tipo: 'remover', itens: recriaveis.map(g => ({ gid: g.id, dispId: g.dispId, ini: g.ini, fim: g.fim, est: leiLimpoEst(leiEstiloDe(g)), nota: g.nota || '' })) });
    leiAtualizarArtigosDe(objs.map(g => g.dispId));
    leiEsconderBarra();
}
// Lixeira com um bloco selecionado (vários dispositivos/linhas): apaga TODOS os grifos que encostam na seleção.
// Se algum tiver comentário, pergunta antes (o comentário vai junto).
async function leiRemoverNaSelecao() {
    const trechos = leiSelecaoPendente || [];
    const gs = leiMeus.grifos.filter(g => !g.orfao && trechos.some(t => t.dispId === g.dispId && g.ini < t.fim && g.fim > t.ini));
    if (!gs.length) return leiDica('Não há formatação neste trecho para remover.');
    const comNota = gs.filter(g => g.nota).length;
    if (comNota && typeof confirm === 'function' && !confirm(`Remover a formatação de ${gs.length} trecho(s), incluindo ${comNota} comentário(s)?`)) return;
    return leiRemoverGrifos(gs.map(g => g.id));
}
function leiRemoverGrifo(gid) { return gid ? leiRemoverGrifos([gid]) : null; }

async function leiFerr(id) {
    clearTimeout(leiHideTimer);
    if (id === 'desfazer') return leiDesfazer();
    if (id === 'refazer') return leiRefazer();
    if (id === 'pincel') return leiPincelAcao();
    if (id === 'nota') return leiAbrirEditorNota();
    const alvos = leiAlvosObjs();
    if (!alvos.length && !leiSelecaoPendente) return leiDica('Selecione um trecho do texto, ou toque num grifo, e escolha a ferramenta.');
    if (id === 'remover') return alvos.length ? leiRemoverGrifos(alvos.map(g => g.id)) : leiRemoverNaSelecao();
    const base = alvos.length ? leiEstiloDe(alvos[0]) : { f: 0, c: 0, b: 0, i: 0, u: 0, s: 0, m: 0 };
    let mud;
    const mk = id.match(/^m(\d)$/);
    if (mk) {
        if (!leiMarc(mk[1])) return leiDica('Esse marcador foi removido. Crie um em ✏️ Personalizar.');
        mud = { m: base.m === Number(mk[1]) ? 0 : Number(mk[1]) };   // tocar no marcador ativo tira
        await (alvos.length ? leiMudarEstilo(alvos, mud, false) : leiAplicarNovo(mud));
        // O marcador já é uma anotação em potencial: ao marcar, abre o pop-up para escrever (ex.: em qual prova caiu). "Pular" deixa só o marcador.
        if (mud.m && leiAlvosObjs().length) leiAbrirEditorNotaMarc();
        return;
    }
    const m = id.match(/^([fc])(\d)$/);
    if (m) mud = { [m[1]]: base[m[1]] === Number(m[2]) ? 0 : Number(m[2]) };   // tocar na cor já ativa desliga
    else if (id === 'u') mud = { u: (base.u + 1) % 4 };                        // simples → duplo → ondulado → sem
    else if (id === 'b' || id === 'i' || id === 's' || id === 'a') mud = { [id]: base[id] ? 0 : 1 };
    else return;
    return alvos.length ? leiMudarEstilo(alvos, mud, false) : leiAplicarNovo(mud);
}

// Pincel de formatação: copia o estilo de um grifo e aplica em outro trecho selecionado.
function leiPincelAcao() {
    if (leiPincel && leiSelecaoPendente) {
        const est = leiPincel;
        leiPincel = null;
        return leiAplicarNovo(est, '', true);
    }
    const alvos = leiAlvosObjs();
    if (alvos.length) {
        const est = leiLimpoEst(leiEstiloDe(alvos[0]));
        if (!Object.keys(est).length) return leiDica('Este trecho não tem formatação para copiar.');
        leiPincel = est;
        return leiDica('Formato copiado. Selecione o trecho e toque em 🖌 para aplicar.');
    }
    if (leiPincel) leiPincel = null;
    else return leiDica('Toque num trecho já formatado para copiar o formato dele.');
    leiAtualizarFerramentas();
}

// ---------- Desfazer / refazer ----------

function leiHistRegistrar(op) {
    leiHist.desfazer.push(op);
    if (leiHist.desfazer.length > 40) leiHist.desfazer.shift();
    leiHist.refazer = [];
}

async function leiRodarOp(op, desfazer) {
    const tocados = [];
    if (op.tipo === 'criar' || op.tipo === 'remover') {
        const apagar = (op.tipo === 'criar') === desfazer;   // desfazer "criar" e refazer "remover" apagam
        for (const it of op.itens) {
            if (apagar) {
                const g = leiGrifoPorId(it.gid);
                if (!g) continue;
                await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(g.id)}`, 'DELETE');
                leiMeus.grifos = leiMeus.grifos.filter(x => x !== g);
            } else {
                const novos = await leiCriarGrifos([{ dispId: it.dispId, ini: it.ini, fim: it.fim }], it.est, it.nota);
                leiAlias.set(it.gid, novos[0].id);   // o grifo recriado tem id novo; os registros antigos passam a apontar para ele
            }
            tocados.push(it.dispId);
        }
    } else if (op.tipo === 'estilo') {
        for (const it of op.itens) {
            const est = desfazer ? it.de : it.para;
            const g = leiGrifoPorId(it.gid);
            if (!g) continue;
            await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(g.id)}`, 'PATCH', { est });
            g.est = est; g.cor = est.f && est.f <= 4 ? est.f : 0;
            tocados.push(g.dispId);
        }
    } else if (op.tipo === 'notaM') {
        const g = leiGrifoPorId(op.gid);
        if (g) {
            const notaM = desfazer ? op.de : op.para;
            await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(g.id)}`, 'PATCH', { notaM });
            g.notaM = notaM;
            tocados.push(g.dispId);
        }
    } else if (op.tipo === 'nota') {
        const g = leiGrifoPorId(op.gid);
        if (g) {
            const nota = desfazer ? op.de : op.para;
            await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(g.id)}`, 'PATCH', { nota });
            g.nota = nota;
            tocados.push(g.dispId);
        }
    }
    leiDesselecionar();
    if (op.tipo === 'criar' || op.tipo === 'remover') leiAlvos = [];   // ids podem ter mudado; estilo/nota mantêm o grifo em edição
    leiAtualizarArtigosDe(tocados);
}

async function leiDesfazer() {
    const op = leiHist.desfazer.pop();
    if (!op) return leiDica('Nada para desfazer.');
    try { await leiRodarOp(op, true); leiHist.refazer.push(op); }
    catch (err) { leiHist.desfazer.push(op); leiAvisarErro(err); }
    leiAtualizarFerramentas();
}
async function leiRefazer() {
    const op = leiHist.refazer.pop();
    if (!op) return leiDica('Nada para refazer.');
    try { await leiRodarOp(op, false); leiHist.desfazer.push(op); }
    catch (err) { leiHist.refazer.push(op); leiAvisarErro(err); }
    leiAtualizarFerramentas();
}

// ---------- Comentário (anotação do trecho) ----------

function leiAbrirEditorNota() {
    const alvos = leiAlvosObjs();
    if (alvos.length) leiNotaModo = { tipo: 'editar', gid: alvos[0].id };
    else if (leiSelecaoPendente) leiNotaModo = { tipo: 'nova' };
    else return leiDica('Selecione um trecho do texto, ou toque num grifo, para comentar.');
    leiMostrarBarra('nota');
    const ta = leiNotaPrepararEditor('lei-barra-nota-texto');
    if (ta) ta.focus();
}

// Anotação do marcador: só existe num grifo que já tem marcador (🎯 + "caiu na prova X").
function leiAbrirEditorNotaMarc() {
    const g = leiAlvosObjs().find(x => leiEstiloDe(x).m && leiMarc(leiEstiloDe(x).m));
    if (!g) return leiDica('Primeiro aplique um marcador no trecho (🔥 🎯 ⚠️...), depois escreva a anotação dele.');
    leiNotaModo = { tipo: 'editar', gid: g.id, campo: 'marc' };
    leiMostrarBarra('nota');
    const ta = leiNotaPrepararEditor('lei-barra-nota-texto');
    if (ta) ta.focus();
}

// Salva o comentário do editor: cria o grifo (trecho novo, sem formatação) ou troca a nota de um grifo.
async function leiSalvarNotaTrecho() {
    if (!document.getElementById('lei-barra-nota-texto') || !leiNotaModo) return;
    const texto = leiNotaLer('lei-barra-nota-texto', leiNotaModo.campo === 'marc' ? 1000 : 5000);
    if (texto === null) return;
    if (leiNotaModo.tipo === 'nova') {
        if (!texto) return alert('Escreva o comentário (ou use as ferramentas para só formatar).');
        return leiAplicarNovo({}, texto);
    }
    const g = leiGrifoPorId(leiNotaModo.gid);
    if (!g) return leiEsconderBarra();
    if (leiNotaModo.campo === 'marc') {
        const deM = g.notaM || '';
        try { await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(g.id)}`, 'PATCH', { notaM: texto }); } catch (err) { return leiAvisarErro(err); }
        g.notaM = texto;
        leiHistRegistrar({ tipo: 'notaM', gid: g.id, de: deM, para: texto });
        leiNotaModo = null;
        leiDesselecionar();
        leiAtualizarArtigosDe([g.dispId]);
        if (leiBarraVisivel()) leiMostrarBarra('ferr');
        leiAtualizarFerramentas();
        return;
    }
    const de = g.nota || '';
    try {
        await leiApi(`${leiUrlGrifos()}/${encodeURIComponent(g.id)}`, 'PATCH', { nota: texto });
    } catch (err) { return leiAvisarErro(err); }
    g.nota = texto;
    leiHistRegistrar({ tipo: 'nota', gid: g.id, de, para: texto });
    leiNotaModo = null;
    leiDesselecionar();
    leiAtualizarArtigosDe([g.dispId]);
    // Sem comentário e sem formatação não sobra nada para mostrar: remove o grifo.
    if (!texto && !Object.keys(leiLimpoEst(leiEstiloDe(g))).length) return leiRemoverGrifos([g.id]);
    if (leiBarraVisivel()) leiMostrarBarra('ferr');
    leiAtualizarFerramentas();
}

// ---------- Toque num grifo ----------

function leiToqueGrifo(gid) {
    // Se há seleção em andamento, o toque é parte dela, não um pedido de edição.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    clearTimeout(leiHideTimer);
    const antes = leiAlvosObjs().map(g => g.dispId);
    leiAlvos = [gid];
    leiSelecaoPendente = null;
    leiNotaModo = null;
    const marca = document.querySelector ? document.querySelector(`.lei-grifo[data-gid="${gid}"]`) : null;
    leiAncora = marca ? leiAncoraDeRect(marca.getBoundingClientRect()) : leiAncora;
    leiMostrarBarra('ferr');
    leiAtualizarFerramentas();
    const g = leiGrifoPorId(gid);
    if (g && (g.nota || g.notaM || leiTemMarc(g))) leiMostrarBalao([g]); else leiEsconderBalao();
    leiAtualizarArtigosDe(g ? [...antes, g.dispId] : antes);   // marca visualmente o grifo em edição
}

// Abre o editor a partir da lista de anotações do artigo (botão "Editar" da nota do trecho).
function leiEditarNotaMarcDoGrifo(gid) {
    clearTimeout(leiHideTimer);
    leiAlvos = [gid];
    leiSelecaoPendente = null;
    const alvo = document.querySelector ? document.querySelector(`.lei-grifo[data-gid="${gid}"]`) : null;
    if (alvo && alvo.getBoundingClientRect) leiAncora = leiAncoraDeRect(alvo.getBoundingClientRect()) || leiAncora;
    leiAbrirEditorNotaMarc();
}
function leiEditarNotaDoGrifo(gid) {
    clearTimeout(leiHideTimer);
    leiAlvos = [gid];
    leiSelecaoPendente = null;
    // O pop-up abre junto ao trecho: usa o próprio grifo na tela (ou o artigo, se o grifo não estiver visível).
    const g = leiGrifoPorId(gid);
    const alvo = document.querySelector ? (document.querySelector(`.lei-grifo[data-gid="${gid}"]`) || (g && document.getElementById('lei-art-' + g.dispId.split('.')[0]))) : null;
    if (alvo && alvo.getBoundingClientRect) leiAncora = leiAncoraDeRect(alvo.getBoundingClientRect()) || leiAncora;
    leiAbrirEditorNota();
}

// ---------- O que mudou / navegação ----------

async function leiAlternarMudancas() {
    const box = document.getElementById('lei-mudancas');
    if (box.style.display !== 'none') { box.style.display = 'none'; return; }
    box.style.display = 'block';
    box.innerHTML = '<p class="questoes-vazio">Carregando...</p>';
    try {
        const res = await fetch(`/api/leis/${encodeURIComponent(leiAberta)}/mudancas`);
        const dados = await res.json();
        if (!res.ok || !dados.success) throw new Error('Falha');
        const rot = { alterado: 'alterado', incluido: 'incluído', revogado: 'revogado', removido: 'removido' };
        box.innerHTML = dados.mudancas.length
            ? dados.mudancas.map(m => `
                <div class="lei-mud-grupo"><strong>${leiFormatarData(m.em)}</strong>
                    <div class="lei-mud-itens">${m.mudancas.map(x => `<button type="button" class="btn-secundario" data-art="${escaparHtml(x.art)}" onclick="leiIrParaArtigo(this.dataset.art)">${escaparHtml(x.rotulo)} · ${escaparHtml(rot[x.tipo] || x.tipo)}</button>`).join('')}</div>
                </div>`).join('')
            : '<p class="questoes-topico-sub">Nenhuma mudança registrada desde que o app começou a acompanhar esta lei.</p>';
    } catch (err) {
        box.innerHTML = '<p class="questoes-vazio">Não foi possível carregar as mudanças agora.</p>';
    }
}

function leiIrParaArtigo(artId) {
    leiBusca = ''; leiFiltroMarc = null; leiPrefs.soMeus = false;
    const inp = document.getElementById('lei-busca'); if (inp) inp.value = '';
    const blocoId = leiIdx.blocoDoArt.get(artId);
    if (blocoId) { leiTrechoAberto = blocoId; leiCapsAbertos.add(leiIdx.porId.get(blocoId).capId); }
    renderizarLei();
    const alvo = document.getElementById('lei-art-' + artId);
    if (alvo) {
        alvo.scrollIntoView({ block: 'center' });
        alvo.classList.add('lei-destaque');
        setTimeout(() => alvo.classList.remove('lei-destaque'), 2500);
    }
}

// ==================================================================
// VIEW: CONFIGURAÇÕES (tema, fundo, apelido, importar tópicos)
// ==================================================================

// --- Uso da IA (todos) ---
async function carregarUsoIaConfig() {
    const texto = document.getElementById('config-ia-texto');
    const barra = document.getElementById('config-ia-barra');
    if (!texto || !barra) return;
    try {
        const res = await fetch('/api/ia/uso');
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        const perc = Math.min(100, Math.round((d.usados / d.limite) * 100));
        barra.style.width = perc + '%';
        barra.classList.toggle('cheio', perc >= 90);
        texto.textContent = `Neste mês você usou ${d.usados.toLocaleString('pt-BR')} de ${d.limite.toLocaleString('pt-BR')} tokens (${perc}%).`;
    } catch (err) {
        console.error('Erro ao carregar o uso da IA:', err);
        texto.textContent = 'Não foi possível carregar o uso da IA agora.';
    }
}

// --- Administração de acessos (só administradores) ---
function mostrarErroAdmin(msg) {
    const el = document.getElementById('admin-acessos-erro');
    if (!el) return;
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
}

function linhaAcesso(p, ehAdminLinha) {
    const meta = p.jaEntrou
        ? `${escaparHtml(p.nome || 'Já entrou')} · IA este mês: ${Number(p.tokensIa || 0).toLocaleString('pt-BR')} tokens`
        : 'Ainda não entrou';
    return `
        <div class="admin-acesso-linha">
            <div class="admin-acesso-info">
                <span class="admin-acesso-email">${escaparHtml(p.email)}</span>
                <span class="admin-acesso-meta">${meta}</span>
            </div>
            ${ehAdminLinha
                ? '<span class="admin-acesso-tag">Administrador</span>'
                : `<button type="button" class="btn-perigo" data-email="${escaparHtml(p.email)}" onclick="removerAcesso(this.dataset.email)">Remover</button>`}
        </div>`;
}

async function carregarAdminAcessos() {
    if (!document.getElementById('config-bloco-admin')) return;
    try {
        const [resA, resM] = await Promise.all([fetch('/api/admin/acessos'), fetch('/api/admin/modelo-padrao')]);
        const dados = await resA.json();
        if (!dados.success) throw new Error(dados.error || 'Falha');
        const sub = document.getElementById('admin-acessos-sub');
        if (sub) sub.textContent = dados.restrito
            ? 'Testes fechados LIGADOS: só administradores e os e-mails abaixo conseguem entrar (inclusive o teste grátis).'
            : 'Atenção: o acesso está ABERTO a qualquer pessoa (variável ACESSO_ABERTO=1 no Railway). A lista abaixo não está sendo exigida.';
        const lista = document.getElementById('admin-acessos-lista');
        if (lista) lista.innerHTML = dados.admins.map(p => linhaAcesso(p, true)).join('')
            + (dados.liberados.length ? dados.liberados.map(p => linhaAcesso(p, false)).join('') : '<p class="config-texto-ajuda">Ninguém liberado ainda. Digite um e-mail acima.</p>');

        const modelo = await resM.json();
        const st = document.getElementById('admin-modelo-status');
        if (st) st.textContent = modelo.meta
            ? `Publicado em ${new Date(modelo.meta.publicadoEm).toLocaleString('pt-BR')} por ${modelo.meta.publicadoPor}: ${modelo.meta.itens} tópicos, ${modelo.meta.baralhos} baralhos e ${modelo.meta.cartoes} cartões.`
            : 'Ainda não publicado. Usuários novos entram sem edital nem flashcards.';
    } catch (err) {
        console.error('Erro ao carregar acessos:', err);
        mostrarErroAdmin('Não foi possível carregar os acessos agora.');
    }
}

async function liberarAcesso() {
    const input = document.getElementById('admin-acesso-email');
    if (!input) return;
    const email = input.value.trim();
    mostrarErroAdmin('');
    if (!email) return;
    try {
        const res = await fetch('/api/admin/acessos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        input.value = '';
        await carregarAdminAcessos();
    } catch (err) {
        mostrarErroAdmin(err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível liberar agora.');
    }
}

async function removerAcesso(email) {
    if (!email) return;
    if (!confirm(`Remover ${email}? A pessoa perde o acesso na hora (os dados dela ficam guardados).`)) return;
    mostrarErroAdmin('');
    try {
        const res = await fetch('/api/admin/acessos', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        await carregarAdminAcessos();
    } catch (err) {
        mostrarErroAdmin(err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível remover agora.');
    }
}

async function publicarModeloPadrao() {
    if (!confirm('Publicar o plano ENAM e os baralhos ENAM da SUA conta como padrão para usuários novos? Isso substitui o modelo anterior (quem já tem conta não é alterado).')) return;
    const btn = document.getElementById('btn-publicar-modelo');
    if (btn) btn.disabled = true;
    mostrarErroAdmin('');
    try {
        const res = await fetch('/api/admin/modelo-padrao/publicar', { method: 'POST' });
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        await carregarAdminAcessos();
    } catch (err) {
        mostrarErroAdmin(err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível publicar agora.');
    } finally {
        if (btn) btn.disabled = false;
    }
}

// ==================================================================
// ABA GERAL: calendário (provas/aulas + contagem regressiva), lembretes e despesas
// ==================================================================
// Datas são texto AAAA-MM-DD (igual ao servidor), sempre no relógio LOCAL da pessoa.
let geralDados = { eventos: [], lembretes: [], despesas: [] };
let geralSecao = 'calendario';
let calMesAtual = null;          // 1º dia do mês exibido no calendário
let calDiaSelecionado = null;    // AAAA-MM-DD
let eventoEmEdicao = null;
let despesaEmEdicao = null;
let despesaMes = null;           // AAAA-MM

const NOMES_TIPO_EVENTO = { prova: 'Prova', aula: 'Aula', outro: 'Outro' };
// Config da aba Geral (vem do servidor): salário alvo + categorias criadas pela pessoa.
let geralConfig = { salarioAlvo: null, categoriasDespesa: [], categoriasEvento: [] };
let lembreteEmEdicao = null;
const nomeTipoEvento = k => NOMES_TIPO_EVENTO[k] || k;
const nomeCategoriaDespesa = k => NOMES_CATEGORIA_DESPESA[k] || k;
// Cor de um tipo de evento: padrão (prova/aula/outro) ou o índice 0-7 guardado na categoria personalizada.
function classeCorEvento(tipo) {
    if (NOMES_TIPO_EVENTO[tipo]) return 'cal-' + tipo;
    const c = geralConfig.categoriasEvento.find(x => x.nome === tipo);
    return 'cal-cor-' + (c ? c.cor : 0);
}
const NOMES_CATEGORIA_DESPESA = { inscricao: 'Inscrição', curso: 'Curso', material: 'Material', viagem: 'Viagem', outros: 'Outros' };
const NOMES_MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

function dataParaStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function hojeStr() { return dataParaStr(new Date()); }
function strParaData(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function dataCurtaBR(s) { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; }
// Dias entre hoje e a data (negativo = já passou). Usa meio-dia pra não errar no horário de verão.
function diasAteData(s) {
    const a = strParaData(hojeStr()), b = strParaData(s);
    a.setHours(12); b.setHours(12);
    return Math.round((b - a) / 86400000);
}
function textoFaltam(dias) {
    if (dias === 0) return 'É hoje!';
    if (dias === 1) return 'É amanhã!';
    if (dias < 0) return `Passou há ${-dias} dia(s)`;
    return `Faltam ${dias} dias`;
}
function formatarReais(v) { return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); }

async function geralCarregarTudo() {
    try {
        const [e, l, d, g] = await Promise.all([fetch('/api/eventos'), fetch('/api/lembretes'), fetch('/api/despesas'), fetch('/api/geral/config')]);
        const [ev, lb, dp, cfg] = await Promise.all([e.json(), l.json(), d.json(), g.json()]);
        if (cfg.success) geralConfig = { salarioAlvo: cfg.salarioAlvo, categoriasDespesa: cfg.categoriasDespesa || [], categoriasEvento: cfg.categoriasEvento || [] };
        geralDados.eventos = ev.eventos || [];
        geralDados.lembretes = lb.lembretes || [];
        geralDados.despesas = dp.despesas || [];
    } catch (err) {
        console.error('Erro ao carregar a aba Geral:', err);
    }
    atualizarBadgeGeral();
    renderizarSelectsCategorias();
}

// Lembretes pendentes que já venceram ou são de hoje.
function lembretesDeHoje() {
    const hoje = hojeStr();
    return geralDados.lembretes.filter(l => !l.feito && l.data <= hoje);
}
function atualizarBadgeGeral() {
    const el = document.getElementById('geral-badge');
    if (!el) return;
    const n = lembretesDeHoje().length;
    el.textContent = n > 99 ? '99+' : String(n);
    el.style.display = n > 0 ? 'inline-block' : 'none';
}

async function abrirGeral() {
    const hoje = new Date();
    if (!calMesAtual) calMesAtual = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
    if (!calDiaSelecionado) calDiaSelecionado = hojeStr();
    if (!despesaMes) despesaMes = hojeStr().slice(0, 7);
    ['ev-data', 'lb-data', 'dp-data'].forEach(id => { const el = document.getElementById(id); if (el && !el.value) el.value = hojeStr(); });
    await geralCarregarTudo();
    geralMostrarSecao(geralSecao);
}

function geralMostrarSecao(secao) {
    geralSecao = secao;
    ['calendario', 'lembretes', 'despesas'].forEach(s => {
        const el = document.getElementById('geral-sec-' + s);
        if (el) el.style.display = s === secao ? 'block' : 'none';
    });
    document.querySelectorAll('#geral-secoes .escopo-pill').forEach(b => b.classList.toggle('ativo', b.dataset.secao === secao));
    if (secao === 'calendario') renderizarCalendario();
    if (secao === 'lembretes') renderizarLembretes();
    if (secao === 'despesas') renderizarDespesas();
}

function geralMostrarErro(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
}
async function geralEnviar(url, metodo, corpo) {
    const res = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.success) throw new Error(d.error || 'Não foi possível salvar agora.');
    return d;
}

// ---- Calendário
function calMudarMes(delta) {
    const hoje = new Date();
    if (delta === 0) { calMesAtual = new Date(hoje.getFullYear(), hoje.getMonth(), 1); calDiaSelecionado = hojeStr(); }
    else calMesAtual = new Date(calMesAtual.getFullYear(), calMesAtual.getMonth() + delta, 1);
    renderizarCalendario();
}

function calSelecionarDia(dia) {
    calDiaSelecionado = dia;
    renderizarCalendario();
}

function renderizarCalendario() {
    const titulo = document.getElementById('cal-titulo-mes');
    const grade = document.getElementById('cal-grade');
    if (!titulo || !grade) return;
    titulo.textContent = `${NOMES_MESES[calMesAtual.getMonth()]} ${calMesAtual.getFullYear()}`;

    const ano = calMesAtual.getFullYear(), mes = calMesAtual.getMonth();
    const primeiroDiaSemana = new Date(ano, mes, 1).getDay();
    const diasNoMes = new Date(ano, mes + 1, 0).getDate();
    const hoje = hojeStr();
    const porDia = new Map();
    geralDados.eventos.forEach(e => { if (!porDia.has(e.data)) porDia.set(e.data, []); porDia.get(e.data).push(e); });

    let html = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map(d => `<div class="cal-cab">${d}</div>`).join('');
    for (let i = 0; i < primeiroDiaSemana; i++) html += '<div class="cal-vazio"></div>';
    for (let d = 1; d <= diasNoMes; d++) {
        const dia = `${ano}-${String(mes + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const evs = porDia.get(dia) || [];
        const tipos = [...new Set(evs.map(e => e.tipo))];
        html += `<button type="button" class="cal-dia${dia === hoje ? ' cal-hoje' : ''}${dia === calDiaSelecionado ? ' cal-sel' : ''}" data-dia="${dia}" onclick="calSelecionarDia(this.dataset.dia)">
            <span>${d}</span>
            <span class="cal-pontos">${tipos.map(t => `<i class="cal-ponto ${classeCorEvento(t)}"></i>`).join('')}</span>
        </button>`;
    }
    grade.innerHTML = html;

    const tituloDia = document.getElementById('cal-dia-titulo');
    if (tituloDia) tituloDia.textContent = calDiaSelecionado === hoje ? `Hoje (${dataCurtaBR(calDiaSelecionado)})` : dataCurtaBR(calDiaSelecionado);
    const lista = document.getElementById('cal-dia-lista');
    if (lista) {
        const doDia = porDia.get(calDiaSelecionado) || [];
        lista.innerHTML = doDia.length ? doDia.map(htmlLinhaEvento).join('') : '<p class="config-texto-ajuda">Nenhum evento neste dia.</p>';
    }
    const prox = document.getElementById('cal-proximos');
    if (prox) {
        const futuros = geralDados.eventos.filter(e => e.data >= hoje).slice(0, 8);
        prox.innerHTML = futuros.length ? futuros.map(htmlLinhaEvento).join('') : '<p class="config-texto-ajuda">Nenhum evento futuro. Que tal cadastrar a data da sua prova?</p>';
    }
}

function htmlLinhaEvento(e) {
    const dias = diasAteData(e.data);
    return `
        <div class="admin-acesso-linha sugestao-linha">
            <span class="cal-ponto ${classeCorEvento(e.tipo)} cal-ponto-linha"></span>
            <div class="admin-acesso-info">
                <span class="admin-acesso-email">${escaparHtml(e.titulo)}</span>
                <span class="admin-acesso-meta">${escaparHtml(nomeTipoEvento(e.tipo))} · ${dataCurtaBR(e.data)}${e.hora ? ' às ' + escaparHtml(e.hora) : ''}${e.contagem ? ' · ' + textoFaltam(dias) : ''}</span>
                ${e.obs ? `<span class="admin-acesso-meta">${escaparHtml(e.obs)}</span>` : ''}
            </div>
            <button type="button" class="btn-secundario" data-id="${escaparHtml(e.id)}" onclick="eventoEditar(this.dataset.id)">Editar</button>
            <button type="button" class="btn-perigo" data-id="${escaparHtml(e.id)}" onclick="eventoExcluir(this.dataset.id)">✕</button>
        </div>`;
}

function eventoAbrirForm() {
    eventoEmEdicao = null;
    document.getElementById('ev-titulo').value = '';
    document.getElementById('ev-data').value = calDiaSelecionado || hojeStr();
    document.getElementById('ev-hora').value = '';
    document.getElementById('ev-tipo').value = 'prova';
    document.getElementById('ev-contagem').checked = true;
    document.getElementById('ev-obs').value = '';
    geralMostrarErro('ev-erro', '');
    document.getElementById('ev-form').style.display = 'block';
    document.getElementById('ev-titulo').focus();
}
function eventoFecharForm() { document.getElementById('ev-form').style.display = 'none'; eventoEmEdicao = null; }

function eventoEditar(id) {
    const e = geralDados.eventos.find(x => x.id === id);
    if (!e) return;
    eventoAbrirForm();
    eventoEmEdicao = id;
    document.getElementById('ev-titulo').value = e.titulo;
    document.getElementById('ev-data').value = e.data;
    document.getElementById('ev-hora').value = e.hora || '';
    document.getElementById('ev-tipo').value = e.tipo;
    document.getElementById('ev-contagem').checked = !!e.contagem;
    document.getElementById('ev-obs').value = e.obs || '';
}

async function salvarEvento() {
    geralMostrarErro('ev-erro', '');
    const corpo = {
        titulo: document.getElementById('ev-titulo').value, data: document.getElementById('ev-data').value,
        hora: document.getElementById('ev-hora').value, tipo: document.getElementById('ev-tipo').value,
        contagem: document.getElementById('ev-contagem').checked, obs: document.getElementById('ev-obs').value
    };
    try {
        if (eventoEmEdicao) await geralEnviar(`/api/eventos/${encodeURIComponent(eventoEmEdicao)}`, 'PUT', corpo);
        else await geralEnviar('/api/eventos', 'POST', corpo);
        if (corpo.data) { calDiaSelecionado = corpo.data; calMesAtual = new Date(strParaData(corpo.data).getFullYear(), strParaData(corpo.data).getMonth(), 1); }
        eventoFecharForm();
        await geralCarregarTudo();
        renderizarCalendario();
    } catch (err) { geralMostrarErro('ev-erro', err.message); }
}

async function eventoExcluir(id) {
    if (!confirm('Excluir este evento?')) return;
    try {
        await geralEnviar(`/api/eventos/${encodeURIComponent(id)}`, 'DELETE');
        await geralCarregarTudo();
        renderizarCalendario();
    } catch (err) { alert(err.message); }
}

// ---- Lembretes
function htmlLinhaLembrete(l, concluido) {
    const dias = diasAteData(l.data);
    const atrasado = !concluido && dias < 0;
    const rep = l.repete === 'diaria' ? ' · todo dia' : l.repete === 'semanal' ? ' · toda semana' : '';
    return `
        <div class="admin-acesso-linha sugestao-linha${atrasado ? ' lembrete-atrasado' : ''}">
            <div class="admin-acesso-info">
                <span class="admin-acesso-email">${escaparHtml(l.texto)}</span>
                <span class="admin-acesso-meta">${dataCurtaBR(l.data)}${l.hora ? ' às ' + escaparHtml(l.hora) : ''}${rep}${concluido ? '' : ' · ' + (atrasado ? 'Atrasado' : textoFaltam(dias))}</span>
                ${Array.isArray(l.itens) && l.itens.length ? `<ul class="lembrete-itens">${l.itens.map(i => `<li>${escaparHtml(i.rotulo)}</li>`).join('')}</ul>` : ''}
            </div>
            ${concluido
                ? `<button type="button" class="btn-secundario" data-id="${escaparHtml(l.id)}" onclick="lembreteReabrir(this.dataset.id)">Reabrir</button>`
                : `${l.tipo === 'questoes' ? '<button type="button" class="btn-secundario" onclick="trocarView(\'questoes\')">📝 Questões</button>' : ''}
                   <button type="button" data-id="${escaparHtml(l.id)}" onclick="lembreteConcluir(this.dataset.id)">✓ Feito</button>
                   <button type="button" class="btn-secundario" data-id="${escaparHtml(l.id)}" onclick="lembreteEditar(this.dataset.id)">Editar</button>`}
            <button type="button" class="btn-perigo" data-id="${escaparHtml(l.id)}" onclick="lembreteExcluir(this.dataset.id)">✕</button>
        </div>`;
}

function renderizarLembretes() {
    const pend = document.getElementById('lb-pendentes');
    const conc = document.getElementById('lb-concluidos');
    if (!pend || !conc) return;
    const pendentes = geralDados.lembretes.filter(l => !l.feito);
    const feitos = geralDados.lembretes.filter(l => l.feito).slice(-10).reverse();
    pend.innerHTML = pendentes.length ? pendentes.map(l => htmlLinhaLembrete(l, false)).join('') : '<p class="config-texto-ajuda">Nenhum lembrete pendente. 🎉</p>';
    conc.innerHTML = feitos.length ? feitos.map(l => htmlLinhaLembrete(l, true)).join('') : '<p class="config-texto-ajuda">Nada concluído ainda.</p>';
}

async function salvarLembrete() {
    geralMostrarErro('lb-erro', '');
    const corpo = {
        texto: document.getElementById('lb-texto').value, data: document.getElementById('lb-data').value,
        hora: document.getElementById('lb-hora').value, repete: document.getElementById('lb-repete').value
    };
    try {
        if (lembreteEmEdicao) await geralEnviar(`/api/lembretes/${encodeURIComponent(lembreteEmEdicao)}`, 'PUT', corpo);
        else await geralEnviar('/api/lembretes', 'POST', corpo);
        lembreteCancelarEdicao();
        await geralCarregarTudo();
        renderizarLembretes();
    } catch (err) { geralMostrarErro('lb-erro', err.message); }
}
function lembreteCancelarEdicao() {
    lembreteEmEdicao = null;
    document.getElementById('lb-texto').value = '';
    document.getElementById('lb-hora').value = '';
    document.getElementById('lb-repete').value = 'nenhuma';
    document.getElementById('lb-form-titulo').textContent = 'Novo lembrete';
    document.getElementById('lb-btn-salvar').textContent = 'Adicionar';
    document.getElementById('lb-btn-cancelar').style.display = 'none';
    geralMostrarErro('lb-erro', '');
}

function lembreteEditar(id) {
    const l = geralDados.lembretes.find(x => x.id === id);
    if (!l) return;
    lembreteEmEdicao = id;
    document.getElementById('lb-texto').value = l.texto;
    document.getElementById('lb-data').value = l.data;
    document.getElementById('lb-hora').value = l.hora || '';
    document.getElementById('lb-repete').value = l.repete || 'nenhuma';
    document.getElementById('lb-form-titulo').textContent = 'Editar lembrete';
    document.getElementById('lb-btn-salvar').textContent = 'Salvar';
    document.getElementById('lb-btn-cancelar').style.display = '';
    if (window.scrollTo) window.scrollTo(0, 0);
    document.getElementById('lb-texto').focus();
}

async function lembreteConcluir(id) {
    try { await geralEnviar(`/api/lembretes/${encodeURIComponent(id)}/concluir`, 'POST', {}); await geralCarregarTudo(); renderizarLembretes(); }
    catch (err) { alert(err.message); }
}
async function lembreteReabrir(id) {
    try { await geralEnviar(`/api/lembretes/${encodeURIComponent(id)}/concluir`, 'POST', { feito: false }); await geralCarregarTudo(); renderizarLembretes(); }
    catch (err) { alert(err.message); }
}
async function lembreteExcluir(id) {
    if (!confirm('Excluir este lembrete?')) return;
    try { await geralEnviar(`/api/lembretes/${encodeURIComponent(id)}`, 'DELETE'); await geralCarregarTudo(); renderizarLembretes(); }
    catch (err) { alert(err.message); }
}

// ---- Lembrete de questões (botão no Resumo): cria um lembrete comum
// "Fazer questões de <matéria>", então aparece igual aos da aba Lembretes.
// Seleção igual à do modal de estudo: Edital → Matéria → Tópico → Subtópico.
// Dá pra marcar a matéria inteira ("Toda a matéria") ou tópicos/subtópicos específicos.
let lqItens = [];                 // itens do edital do plano escolhido
let lqMaterias = new Set();       // matérias inteiras marcadas
let lqTopicos = new Map();        // chave -> rótulo (tópicos/subtópicos marcados)
let lqMateriasAbertas = new Set();
let lqTopicosAbertos = new Set();

async function abrirModalLembreteQuestoes() {
    const sel = document.getElementById('lq-plano');
    sel.innerHTML = `<option value="${SESSAO_PLANO_TODOS}">Todos os planos</option>` +
        planosDisponiveis.map(p => `<option value="${escaparHtml(p.nome)}">${escaparHtml(p.nome)}</option>`).join('');
    sel.value = SESSAO_PLANO_TODOS;
    lqMaterias = new Set(); lqTopicos = new Map(); lqMateriasAbertas = new Set(); lqTopicosAbertos = new Set();
    document.getElementById('lq-busca').value = '';
    document.getElementById('lq-quando').value = 'dias';
    document.getElementById('lq-dias').value = '1';
    document.getElementById('lq-data').value = hojeStr();
    geralMostrarErro('lq-erro', '');
    atualizarCamposLembreteQuestoes();
    lqItens = [];
    renderizarArvoreLembreteQuestoes();
    document.getElementById('modal-lembrete-questoes-overlay').style.display = 'flex';
    const itens = await buscarTopicosDoPlanoSessao(SESSAO_PLANO_TODOS);
    lqItens = Array.isArray(itens) ? itens : [];
    renderizarArvoreLembreteQuestoes();
}

async function trocarPlanoLembreteQuestoes() {
    const itens = await buscarTopicosDoPlanoSessao(document.getElementById('lq-plano').value);
    lqItens = Array.isArray(itens) ? itens : [];
    // A seleção é específica de cada plano: recomeça limpa (igual ao modal de estudo).
    lqMaterias = new Set(); lqTopicos = new Map(); lqMateriasAbertas = new Set(); lqTopicosAbertos = new Set();
    renderizarArvoreLembreteQuestoes();
}

function renderizarArvoreLembreteQuestoes() {
    const el = document.getElementById('lq-arvore');
    if (!el) return;
    const termo = (document.getElementById('lq-busca').value || '').toLowerCase();
    const grupos = {};
    lqItens.forEach(item => {
        const sub = Array.isArray(item.subtopicos) && item.subtopicos.some(s => s.texto.toLowerCase().includes(termo));
        if (termo && !item.materia.toLowerCase().includes(termo) && !item.topico.toLowerCase().includes(termo) && !sub) return;
        (grupos[item.materia] = grupos[item.materia] || []).push(item);
    });
    const materias = Object.keys(grupos).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    if (!materias.length) {
        el.innerHTML = '<div class="sessao-topicos-vazio">Nenhuma matéria encontrada. Cadastre matérias na aba Edital.</div>';
        return;
    }
    el.innerHTML = materias.map(materia => {
        const aberta = !!termo || lqMateriasAbertas.has(materia);
        const marcados = grupos[materia].reduce((n, it) => n + (lqTopicos.has(it._id) ? 1 : 0)
            + (it.subtopicos || []).filter(s => lqTopicos.has(`${it._id}::${s.id}`)).length, 0);
        return `
            <div class="sessao-materia-grupo">
                <div class="sessao-materia-titulo" data-m="${escaparHtml(materia)}" onclick="lqAlternarMateria(this.dataset.m)">
                    <span class="seta-sessao">${aberta ? '▾' : '▸'}</span>
                    <span>${escaparHtml(materia)}</span>
                    ${marcados > 0 ? `<span class="sessao-selecionados-badge">${marcados}</span>` : ''}
                </div>
                ${aberta ? `
                    <div class="sessao-materia-topicos">
                        <label class="sessao-topico-item">
                            <input type="checkbox" data-m="${escaparHtml(materia)}" ${lqMaterias.has(materia) ? 'checked' : ''} onchange="lqMarcarMateria(this.dataset.m)">
                            <strong>Toda a matéria</strong>
                        </label>
                        ${grupos[materia].map(it => lqHtmlTopico(it, !!termo)).join('')}
                    </div>` : ''}
            </div>`;
    }).join('');
}

function lqHtmlTopico(item, forcar) {
    const tem = Array.isArray(item.subtopicos) && item.subtopicos.length > 0;
    if (!tem) {
        return `<label class="sessao-topico-item">
            <input type="checkbox" data-k="${escaparHtml(item._id)}" ${lqTopicos.has(item._id) ? 'checked' : ''} onchange="lqMarcarTopico(this.dataset.k)">
            ${escaparHtml(item.topico)}</label>`;
    }
    const aberto = forcar || lqTopicosAbertos.has(item._id);
    const marcados = item.subtopicos.filter(s => lqTopicos.has(`${item._id}::${s.id}`)).length;
    return `<div class="sessao-topico-com-subtopicos">
        <div class="sessao-topico-titulo" data-k="${escaparHtml(item._id)}" onclick="lqAlternarTopico(this.dataset.k)">
            <span class="seta-sessao">${aberto ? '▾' : '▸'}</span>
            <span class="sessao-topico-titulo-texto">${escaparHtml(item.topico)}</span>
            <span class="sessao-subtopicos-contador">${marcados}/${item.subtopicos.length}</span>
        </div>
        ${aberto ? `<div class="sessao-subtopicos-lista">${item.subtopicos.map(s => `
            <label class="sessao-topico-item sessao-subtopico-item">
                <input type="checkbox" data-k="${escaparHtml(item._id + '::' + s.id)}" ${lqTopicos.has(`${item._id}::${s.id}`) ? 'checked' : ''} onchange="lqMarcarTopico(this.dataset.k)">
                ${escaparHtml(s.texto)}</label>`).join('')}</div>` : ''}
    </div>`;
}

function lqAlternarMateria(m) {
    if (lqMateriasAbertas.has(m)) lqMateriasAbertas.delete(m); else lqMateriasAbertas.add(m);
    renderizarArvoreLembreteQuestoes();
}
function lqAlternarTopico(k) {
    if (lqTopicosAbertos.has(k)) lqTopicosAbertos.delete(k); else lqTopicosAbertos.add(k);
    renderizarArvoreLembreteQuestoes();
}
function lqMarcarMateria(m) {
    if (lqMaterias.has(m)) lqMaterias.delete(m); else lqMaterias.add(m);
    renderizarArvoreLembreteQuestoes();
}
// Rótulo legível do tópico/subtópico marcado, com a matéria na frente.
function lqRotulo(chave) {
    const [id, subId] = chave.split('::');
    const it = lqItens.find(x => x._id === id);
    if (!it) return null;
    if (!subId) return `${it.materia} › ${it.topico}`;
    const s = (it.subtopicos || []).find(x => x.id === subId);
    return s ? `${it.materia} › ${it.topico} › ${s.texto}` : null;
}
function lqMarcarTopico(chave) {
    if (lqTopicos.has(chave)) lqTopicos.delete(chave);
    else { const r = lqRotulo(chave); if (r) lqTopicos.set(chave, r); }
    renderizarArvoreLembreteQuestoes();
}

function fecharModalLembreteQuestoes() {
    document.getElementById('modal-lembrete-questoes-overlay').style.display = 'none';
}
function atualizarCamposLembreteQuestoes() {
    const porDias = document.getElementById('lq-quando').value === 'dias';
    document.getElementById('lq-campo-dias').style.display = porDias ? '' : 'none';
    document.getElementById('lq-campo-data').style.display = porDias ? 'none' : '';
}
async function salvarLembreteQuestoes() {
    geralMostrarErro('lq-erro', '');
    const itens = [
        ...[...lqMaterias].map(m => ({ materia: m, rotulo: `${m} (toda a matéria)` })),
        ...[...lqTopicos.values()].map(r => ({ materia: r.split(' › ')[0], rotulo: r }))
    ];
    if (!itens.length) return geralMostrarErro('lq-erro', 'Marque ao menos uma matéria ou tópico.');
    // O título do lembrete é curto (só as matérias); a lista completa de tópicos vai em "itens"
    // e aparece inteira na aba Lembretes, sem corte.
    const materiasUnicas = [...new Set(itens.map(i => i.materia))];
    let texto = `Fazer questões de ${materiasUnicas.join('; ')}`;
    if (texto.length > 140) texto = texto.slice(0, 137) + '...';
    let data;
    if (document.getElementById('lq-quando').value === 'dias') {
        const n = parseInt(document.getElementById('lq-dias').value, 10);
        if (!Number.isFinite(n) || n < 0 || n > 365) return geralMostrarErro('lq-erro', 'Informe de 0 a 365 dias.');
        const d = new Date(); d.setDate(d.getDate() + n);
        data = dataParaStr(d);
    } else {
        data = document.getElementById('lq-data').value;
        if (!data) return geralMostrarErro('lq-erro', 'Informe a data.');
    }
    try {
        await geralEnviar('/api/lembretes', 'POST', { texto, data, hora: '', repete: 'nenhuma', itens });
        fecharModalLembreteQuestoes();
        await carregarAgendaResumo();
        atualizarBadgeGeral();
        if (document.getElementById('lb-pendentes')) renderizarLembretes();
        alert(`Lembrete criado para ${dataCurtaBR(data)}.`);
    } catch (err) { geralMostrarErro('lq-erro', err.message); }
}

// ---- Categorias personalizadas (despesas e eventos)
function renderizarSelectsCategorias() {
    const selD = document.getElementById('dp-categoria');
    const selE = document.getElementById('ev-tipo');
    if (selD) {
        const atual = selD.value;
        selD.innerHTML = [...Object.entries(NOMES_CATEGORIA_DESPESA), ...geralConfig.categoriasDespesa.map(n => [n, n])]
            .map(([k, v]) => `<option value="${escaparHtml(k)}">${escaparHtml(v)}</option>`).join('');
        if ([...selD.options].some(o => o.value === atual)) selD.value = atual;
    }
    if (selE) {
        const atual = selE.value;
        selE.innerHTML = [...Object.entries(NOMES_TIPO_EVENTO), ...geralConfig.categoriasEvento.map(c => [c.nome, c.nome])]
            .map(([k, v]) => `<option value="${escaparHtml(k)}">${escaparHtml(v)}</option>`).join('');
        if ([...selE.options].some(o => o.value === atual)) selE.value = atual;
    }
    const chipsD = document.getElementById('dp-cats-chips');
    if (chipsD) chipsD.innerHTML = geralConfig.categoriasDespesa.length
        ? geralConfig.categoriasDespesa.map(n => `<span class="geral-chip">${escaparHtml(n)} <button type="button" data-nome="${escaparHtml(n)}" onclick="categoriaRemover('despesa', this.dataset.nome)" aria-label="Remover">✕</button></span>`).join('')
        : '<span class="config-texto-ajuda">Nenhuma categoria sua ainda.</span>';
    const chipsE = document.getElementById('ev-cats-chips');
    if (chipsE) chipsE.innerHTML = geralConfig.categoriasEvento.length
        ? geralConfig.categoriasEvento.map(c => `<span class="geral-chip"><i class="cal-ponto cal-cor-${c.cor}"></i> ${escaparHtml(c.nome)} <button type="button" data-nome="${escaparHtml(c.nome)}" onclick="categoriaRemover('evento', this.dataset.nome)" aria-label="Remover">✕</button></span>`).join('')
        : '<span class="config-texto-ajuda">Nenhuma categoria sua ainda.</span>';
}

async function categoriaSalvar(corpo) {
    const d = await geralEnviar('/api/geral/config', 'PUT', corpo);
    geralConfig = { salarioAlvo: d.salarioAlvo, categoriasDespesa: d.categoriasDespesa || [], categoriasEvento: d.categoriasEvento || [] };
    renderizarSelectsCategorias();
}

async function categoriaAdicionar(qual) {
    const input = document.getElementById(qual === 'despesa' ? 'dp-cat-nova' : 'ev-cat-nova');
    const nome = input.value.trim();
    if (!nome) return;
    try {
        if (qual === 'despesa') await categoriaSalvar({ categoriasDespesa: [...geralConfig.categoriasDespesa, nome] });
        else {
            // Cada categoria nova pega a próxima cor da paleta (8 cores, repete depois).
            const cor = (geralConfig.categoriasEvento.length + 3) % 8;
            await categoriaSalvar({ categoriasEvento: [...geralConfig.categoriasEvento, { nome, cor }] });
        }
        input.value = '';
        const sel = document.getElementById(qual === 'despesa' ? 'dp-categoria' : 'ev-tipo');
        if ([...sel.options].some(o => o.value === nome)) sel.value = nome;   // já deixa selecionada
        if (qual === 'evento') renderizarCalendario();
    } catch (err) { alert(err.message); }
}

async function categoriaRemover(qual, nome) {
    if (!confirm(`Remover a categoria "${nome}"? Os itens que já usam ela continuam aparecendo com esse nome.`)) return;
    try {
        if (qual === 'despesa') await categoriaSalvar({ categoriasDespesa: geralConfig.categoriasDespesa.filter(n => n !== nome) });
        else await categoriaSalvar({ categoriasEvento: geralConfig.categoriasEvento.filter(c => c.nome !== nome) });
    } catch (err) { alert(err.message); }
}

// ---- Meta de salário: em quanto tempo o investimento volta
async function salvarSalarioAlvo() {
    geralMostrarErro('dp-salario-erro', '');
    const v = document.getElementById('dp-salario').value;
    try {
        await categoriaSalvar({ salarioAlvo: v === '' ? null : Number(v) });
        renderizarRetornoSalario();
    } catch (err) { geralMostrarErro('dp-salario-erro', err.message); }
}

function renderizarRetornoSalario() {
    const el = document.getElementById('dp-retorno');
    const input = document.getElementById('dp-salario');
    if (!el) return;
    if (input && document.activeElement !== input) input.value = geralConfig.salarioAlvo || '';
    const total = geralDados.despesas.reduce((t, d) => t + d.valor, 0);
    const sal = geralConfig.salarioAlvo;
    if (!sal) { el.innerHTML = '<p class="config-texto-ajuda">Informe o salário que você espera receber depois de aprovada para ver em quanto tempo o dinheiro investido volta.</p>'; return; }
    if (!total) { el.innerHTML = '<p class="config-texto-ajuda">Lance suas despesas para calcular o retorno do investimento.</p>'; return; }
    const meses = total / sal;
    const dias = Math.max(1, Math.ceil(meses * 30));
    const texto = meses < 1 ? `cerca de ${dias} dia(s) de salário` : `${meses.toFixed(1).replace('.', ',')} meses de salário (~${dias} dias)`;
    el.innerHTML = `
        <div class="dp-retorno-card">
            <span>Investido até agora: <strong>${formatarReais(total)}</strong></span>
            <span>Com ${formatarReais(sal)} por mês, você recupera esse valor em</span>
            <strong class="dp-retorno-valor">${texto}</strong>
            <span class="config-texto-ajuda">Conta simples: total das despesas ÷ salário líquido mensal. Não considera reajustes, impostos nem o tempo até a posse.</span>
        </div>`;
}

// ---- Despesas
function despesaMudarMes(delta) {
    const [y, m] = despesaMes.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    despesaMes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    renderizarDespesas();
}

function renderizarDespesas() {
    const tit = document.getElementById('dp-mes-titulo');
    const totais = document.getElementById('dp-totais');
    const lista = document.getElementById('dp-lista');
    if (!tit || !totais || !lista) return;
    const [y, m] = despesaMes.split('-').map(Number);
    tit.textContent = `${NOMES_MESES[m - 1]} ${y}`;
    renderizarRetornoSalario();
    const doMes = geralDados.despesas.filter(d => d.data.startsWith(despesaMes));
    const total = doMes.reduce((t, d) => t + d.valor, 0);
    const totalGeral = geralDados.despesas.reduce((t, d) => t + d.valor, 0);
    const porCat = {};
    doMes.forEach(d => { porCat[d.categoria] = (porCat[d.categoria] || 0) + d.valor; });
    totais.innerHTML = `
        <div class="dp-total-card"><span>Total do mês</span><strong>${formatarReais(total)}</strong></div>
        <div class="dp-total-card"><span>Total geral</span><strong>${formatarReais(totalGeral)}</strong></div>
        ${Object.entries(porCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => `<div class="dp-total-card dp-total-cat"><span>${nomeCategoriaDespesa(c)}</span><strong>${formatarReais(v)}</strong></div>`).join('')}`;
    lista.innerHTML = doMes.length ? doMes.map(d => `
        <div class="admin-acesso-linha sugestao-linha">
            <div class="admin-acesso-info">
                <span class="admin-acesso-email">${escaparHtml(d.descricao)}</span>
                <span class="admin-acesso-meta">${dataCurtaBR(d.data)} · ${nomeCategoriaDespesa(d.categoria)}</span>
            </div>
            <strong class="dp-valor">${formatarReais(d.valor)}</strong>
            <button type="button" class="btn-secundario" data-id="${escaparHtml(d.id)}" onclick="despesaEditar(this.dataset.id)">Editar</button>
            <button type="button" class="btn-perigo" data-id="${escaparHtml(d.id)}" onclick="despesaExcluir(this.dataset.id)">✕</button>
        </div>`).join('') : '<p class="config-texto-ajuda">Nenhuma despesa neste mês.</p>';
}

function despesaCancelarEdicao() {
    despesaEmEdicao = null;
    document.getElementById('dp-valor').value = '';
    document.getElementById('dp-descricao').value = '';
    document.getElementById('dp-form-titulo').textContent = 'Nova despesa';
    document.getElementById('dp-btn-salvar').textContent = 'Adicionar';
    document.getElementById('dp-btn-cancelar').style.display = 'none';
    geralMostrarErro('dp-erro', '');
}

function despesaEditar(id) {
    const d = geralDados.despesas.find(x => x.id === id);
    if (!d) return;
    despesaEmEdicao = id;
    document.getElementById('dp-valor').value = d.valor;
    document.getElementById('dp-data').value = d.data;
    document.getElementById('dp-categoria').value = d.categoria;
    document.getElementById('dp-descricao').value = d.descricao;
    document.getElementById('dp-form-titulo').textContent = 'Editar despesa';
    document.getElementById('dp-btn-salvar').textContent = 'Salvar';
    document.getElementById('dp-btn-cancelar').style.display = '';
    if (window.scrollTo) window.scrollTo(0, 0);
}

async function salvarDespesa() {
    geralMostrarErro('dp-erro', '');
    const corpo = {
        valor: document.getElementById('dp-valor').value, data: document.getElementById('dp-data').value,
        categoria: document.getElementById('dp-categoria').value, descricao: document.getElementById('dp-descricao').value,
        plano: planoAtual || null
    };
    try {
        if (despesaEmEdicao) await geralEnviar(`/api/despesas/${encodeURIComponent(despesaEmEdicao)}`, 'PUT', corpo);
        else await geralEnviar('/api/despesas', 'POST', corpo);
        if (corpo.data) despesaMes = corpo.data.slice(0, 7);
        despesaCancelarEdicao();
        await geralCarregarTudo();
        renderizarDespesas();
    } catch (err) { geralMostrarErro('dp-erro', err.message); }
}
async function despesaExcluir(id) {
    if (!confirm('Excluir esta despesa?')) return;
    try { await geralEnviar(`/api/despesas/${encodeURIComponent(id)}`, 'DELETE'); await geralCarregarTudo(); renderizarDespesas(); }
    catch (err) { alert(err.message); }
}

// ---- Faixa de avisos no Resumo (contagem regressiva + lembretes do dia)
async function carregarAgendaResumo() {
    const el = document.getElementById('resumo-agenda');
    if (!el) return;
    await geralCarregarTudo();
    const hoje = hojeStr();
    const itens = [];
    geralDados.lembretes.filter(l => !l.feito && diasAteData(l.data) <= 1).forEach(l => {
        const dias = diasAteData(l.data);
        itens.push({ ordem: dias, nivel: dias <= 0 ? 'urgente' : 'aviso', icone: '🔔', texto: l.texto, detalhe: dias < 0 ? 'Atrasado' : dias === 0 ? `Hoje${l.hora ? ' às ' + l.hora : ''}` : 'Amanhã' });
    });
    geralDados.eventos.filter(e => e.data >= hoje && (e.contagem || diasAteData(e.data) <= 7)).forEach(e => {
        const dias = diasAteData(e.data);
        itens.push({ ordem: dias + 0.5, nivel: dias <= 1 ? 'urgente' : dias <= 7 ? 'aviso' : 'normal', icone: e.tipo === 'prova' ? '🎯' : e.tipo === 'aula' ? '🎓' : '📌', texto: e.titulo, detalhe: textoFaltam(dias) + (e.hora && dias <= 1 ? ' às ' + e.hora : '') });
    });
    itens.sort((a, b) => a.ordem - b.ordem);
    if (!itens.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = 'flex';
    el.innerHTML = itens.slice(0, 6).map(i => `
        <button type="button" class="resumo-agenda-item resumo-agenda-${i.nivel}" onclick="trocarView('geral')">
            <span class="resumo-agenda-icone">${i.icone}</span>
            <span class="resumo-agenda-texto"><strong>${escaparHtml(i.texto)}</strong><span>${escaparHtml(i.detalhe)}</span></span>
        </button>`).join('');
}

// ==================================================================
// LEIS: cronômetro de leitura (contínuo entre trechos) → sessão "Lei Seca"
// ==================================================================
// Um relógio só, separado do cronômetro da aba Estudos. Ele NÃO para quando a pessoa
// troca de trecho: o tempo vai sendo atribuído ao trecho que está aberto naquele
// momento (leiCron.trechos) e o que sobra (lista de trechos, outras abas) fica em
// foraMs. Ao salvar vira UMA sessão de estudo com o total, e o tempo por trecho
// alimenta o ritmo médio de leitura (rota /api/leis/:lei/tempos).
// Sobrevive a recarregar a página (localStorage).
const LEI_CRON_CHAVE = 'lei_cron';
function leiCronLer() {
    try { const c = JSON.parse(localStorage.getItem(LEI_CRON_CHAVE)); return c && c.leiId && c.trechos ? c : null; } catch (err) { return null; }
}
let leiCron = leiCronLer();
let leiTempos = new Map();   // blocoId -> { segundos, vezes, artigos } da lei aberta
function leiCronSalvar() {
    try { if (leiCron) localStorage.setItem(LEI_CRON_CHAVE, JSON.stringify(leiCron)); else localStorage.removeItem(LEI_CRON_CHAVE); } catch (err) { /* sem storage: segue só em memória */ }
}

// Passa o tempo decorrido desde o último marco para o trecho atual (ou "fora").
function leiCronAcumular() {
    if (!leiCron || leiCron.status !== 'rodando') return;
    const agora = Date.now(), delta = Math.max(0, agora - leiCron.ultimoMarco);
    if (leiCron.atual && leiCron.trechos[leiCron.atual]) leiCron.trechos[leiCron.atual].ms += delta;
    else leiCron.foraMs += delta;
    leiCron.ultimoMarco = agora;
}
function leiCronTotalMs() {
    if (!leiCron) return 0;
    const soma = Object.values(leiCron.trechos).reduce((t, x) => t + x.ms, 0) + leiCron.foraMs;
    return soma + (leiCron.status === 'rodando' ? Math.max(0, Date.now() - leiCron.ultimoMarco) : 0);
}

// Descobre em que trecho a pessoa está agora e registra a troca. Chamado a cada
// renderização das Leis, ao voltar pra lista e ao trocar de aba.
function leiCronSincronizar() {
    if (leiCron) {
        const noTrecho = viewAtual === 'leis' && leiAberta === leiCron.leiId && leiTrechoAberto && leiIdx && leiIdx.porId.has(leiTrechoAberto);
        const novo = noTrecho ? leiTrechoAberto : '';
        if (novo !== leiCron.atual) {
            leiCronAcumular();
            leiCron.atual = novo;
            if (novo && !leiCron.trechos[novo]) {
                const b = leiIdx.porId.get(novo);
                leiCron.trechos[novo] = { ms: 0, rotulo: leiTituloTrecho(b), artigos: b.artIds.length };
            }
            leiCronSalvar();
        }
    }
    leiCronRenderBarra();
}

setInterval(() => {
    if (!leiCron) return;
    document.querySelectorAll('[data-lei-cron-tempo]').forEach(el => { el.textContent = formatarHMS(leiCronTotalMs()); });
}, 1000);

function leiRitmoTexto() {
    if (!leiTempos.size) return '';
    let seg = 0, vezes = 0, art = 0;
    leiTempos.forEach(t => { seg += t.segundos; vezes += t.vezes; art += t.artigos; });
    if (!vezes || !art) return '';
    const minTrecho = seg / vezes / 60;
    return `Seu ritmo nesta lei: ~${minTrecho < 10 ? minTrecho.toFixed(1).replace('.', ',') : Math.round(minTrecho)} min por trecho · ~${Math.round(seg / art)} s por artigo`;
}

function leiCronRenderBarra() {
    const el = document.getElementById('lei-cron-barra');
    const tab = document.getElementById('lei-cron-tab');
    if (tab) tab.style.display = leiCron ? 'inline-block' : 'none';
    if (!el) return;
    if (!leiCron && !leiAberta) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = 'flex';
    const ritmo = leiRitmoTexto();
    if (!leiCron) {
        el.innerHTML = `<button type="button" class="btn-secundario" onclick="leiCronIniciar()" title="Conta o tempo de leitura (continua quando você troca de trecho) e salva como sessão de estudo (Lei Seca)">⏱ Cronometrar minha leitura</button>${ritmo ? `<span class="lei-cron-ritmo">${escaparHtml(ritmo)}</span>` : ''}`;
        return;
    }
    const rodando = leiCron.status === 'rodando';
    const nTrechos = Object.values(leiCron.trechos).filter(t => t.ms >= 10000).length;
    el.innerHTML = `
        <span class="lei-estudo-tempo">⏱ <span data-lei-cron-tempo>${formatarHMS(leiCronTotalMs())}</span></span>
        <span class="lei-cron-info">${escaparHtml(leiCron.leiSigla)}${nTrechos ? ` · ${nTrechos} trecho(s)` : ''}${rodando ? '' : ' · pausado'}</span>
        <button type="button" class="btn-secundario" onclick="leiCronPausarRetomar()">${rodando ? 'Pausar' : 'Retomar'}</button>
        <button type="button" onclick="leiCronSalvarSessao()">Salvar nos estudos</button>
        <button type="button" class="btn-perigo" onclick="leiCronDescartar()" title="Descartar sem salvar">✕</button>
        ${ritmo ? `<span class="lei-cron-ritmo">${escaparHtml(ritmo)}</span>` : ''}`;
}

function leiCronIniciar() {
    if (!leiAberta || !leiDados) return;
    if (cronometroEstado && cronometroEstado.status !== 'parado') {
        return alert('O cronômetro da aba Estudos está ligado. Pare ou salve aquela sessão antes, para o mesmo tempo não ser contado duas vezes.');
    }
    leiCron = { status: 'rodando', ultimoMarco: Date.now(), leiId: leiAberta, leiSigla: leiDados.lei.sigla, atual: '', trechos: {}, foraMs: 0 };
    leiCronSincronizar();   // já registra o trecho aberto, se houver
}

function leiCronPausarRetomar() {
    if (!leiCron) return;
    if (leiCron.status === 'rodando') { leiCronAcumular(); leiCron.status = 'pausado'; }
    else { leiCron.status = 'rodando'; leiCron.ultimoMarco = Date.now(); }
    leiCronSalvar();
    leiCronRenderBarra();
}

function leiCronDescartar() {
    if (!leiCron) return;
    if (!confirm(`Descartar ${formatarHMS(leiCronTotalMs())} de leitura sem salvar?`)) return;
    leiCron = null;
    leiCronSalvar();
    leiCronRenderBarra();
    if (leiTrechoAberto) leiRenderLeitura();
}

async function leiCronSalvarSessao() {
    if (!leiCron) return;
    leiCronAcumular();
    const duracaoSegundos = Math.round(leiCronTotalMs() / 1000);
    if (duracaoSegundos < 60) return alert('Menos de 1 minuto de leitura — continue estudando um pouco mais ou descarte o cronômetro.');
    const c = leiCron;
    try {
        const resTipos = await fetch('/api/tipos-estudo');
        const tipos = await resTipos.json();
        const norm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
        const tipo = (Array.isArray(tipos) ? tipos : []).find(t => norm(t.nome) === 'lei seca');
        if (!tipo) return alert('Não encontrei o tipo de estudo "Lei Seca". Crie-o em Estudos e tente de novo.');
        const trechos = Object.entries(c.trechos).filter(([, t]) => t.ms >= 10000);
        const fim = new Date();
        const res = await fetch('/api/sessoes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                inicio: new Date(fim.getTime() - duracaoSegundos * 1000).toISOString(), fim: fim.toISOString(), duracaoSegundos,
                plano: planoAtual, tipoEstudoId: tipo._id, tipoEstudoNome: tipo.nome, topicos: [],
                acertos: null, erros: null, paginasLidas: null,
                observacoes: `Leitura de lei — ${c.leiSigla}${trechos.length ? ` (${trechos.length} trecho(s))` : ''}`, revisao: { agendada: false, dias: null }
            })
        });
        const d = await res.json();
        if (!res.ok || !d.success) throw new Error(d.error || 'Falha');
        // A sessão já está salva; o tempo por trecho é um extra (se falhar, não perde a sessão).
        try {
            await fetch(`/api/leis/${encodeURIComponent(c.leiId)}/tempos`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ trechos: trechos.map(([blocoId, t]) => ({ blocoId, segundos: Math.round(t.ms / 1000), artigos: t.artigos })) })
            });
        } catch (err) { console.error('Erro ao salvar tempos por trecho:', err); }
        const minutos = Math.round(duracaoSegundos / 60);
        leiCron = null;
        leiCronSalvar();
        try { await atualizarStreak(); } catch (err) { /* não impede o registro */ }
        await leiCarregarTempos();
        if (leiTrechoAberto) leiRenderLeitura(); else leiCronRenderBarra();
        alert(`Sessão salva nos seus estudos: ${minutos} min de Lei Seca.`);
    } catch (err) {
        console.error('Erro ao salvar sessão de lei:', err);
        alert('Não foi possível salvar nos estudos agora. O cronômetro continua guardado — tente de novo.');
    }
}

async function leiCarregarTempos() {
    leiTempos = new Map();
    if (!leiAberta) return;
    const id = leiAberta;
    try {
        const res = await fetch(`/api/leis/${encodeURIComponent(id)}/tempos`);
        const d = await res.json();
        if (d.success && leiAberta === id) leiTempos = new Map(d.tempos.map(t => [t.blocoId, t]));
    } catch (err) { /* o ritmo é opcional */ }
    leiCronRenderBarra();
}

// --- Aba Admin: uso do app, tentativas barradas e sugestões ---
const NOMES_PAGINAS = {
    resumo: 'Resumo', edital: 'Edital', estudos: 'Estudos', flashcards: 'Flashcards', questoes: 'Questões',
    leis: 'Leis', jogo: 'Jogo', estatisticas: 'Estatísticas', analise: 'Análise', conquistas: 'Conquistas',
    configuracoes: 'Configurações', geral: 'Geral', sugestoes: 'Sugestões', admin: 'Admin'
};
const NOMES_TIPO_SUGESTAO = { alterar: 'Alterar página', nova: 'Página nova', remover: 'Remover página', outra: 'Outra ideia' };
const NOMES_STATUS_SUGESTAO = { nova: 'Nova', analise: 'Em análise', feita: 'Feita', recusada: 'Recusada' };

function atualizarBadgeAdmin(qtd) {
    const el = document.getElementById('admin-badge');
    if (!el) return;
    el.textContent = qtd > 99 ? '99+' : String(qtd);
    el.style.display = qtd > 0 ? 'inline-block' : 'none';
    // O mesmo número aparece no bloco "Sugestões" dentro do Admin.
    const sub = document.getElementById('admin-sub-badge');
    if (sub) { sub.textContent = el.textContent; sub.style.display = el.style.display; }
}

// Blocos do Admin: mostra uma seção por vez e lembra a última (só conveniência: se o storage falhar, abre "Visão geral").
const ADMIN_SUBS = ['visao', 'acessos', 'leis', 'sugestoes'];
function adminSub(nome) {
    if (!ADMIN_SUBS.includes(nome)) nome = 'visao';
    document.querySelectorAll('#view-admin .admin-sub').forEach(el => { el.style.display = el.dataset.sub === nome ? 'block' : 'none'; });
    document.querySelectorAll('#view-admin .admin-nav-btn').forEach(b => b.classList.toggle('ativo', b.dataset.sub === nome));
    try { localStorage.setItem('adminSub', nome); } catch (e) { /* sem storage: tudo bem */ }
}

function formatarDuracaoCurta(segundos) {
    const min = Math.round((segundos || 0) / 60);
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
}

async function abrirAdmin() {
    let ultima = 'visao';
    try { ultima = localStorage.getItem('adminSub') || 'visao'; } catch (e) { /* ignora */ }
    adminSub(ultima);
    await Promise.all([carregarAdminUso(), carregarAdminSugestoes(), carregarAdminAcessos(), carregarAdminLeis()]);
}

// ---- Admin: situação das leis (texto do Planalto)
async function carregarAdminLeis() {
    const lista = document.getElementById('admin-leis-lista');
    if (!lista) return;
    try {
        const res = await fetch('/api/admin/leis');
        const d = await res.json();
        if (!d.success) throw new Error('Falha');
        lista.innerHTML = d.leis.map(l => `
            <div class="admin-acesso-linha sugestao-linha">
                <div class="admin-acesso-info">
                    <span class="admin-acesso-email">${escaparHtml(l.nome)}</span>
                    <span class="admin-acesso-meta">${l.disponivel
                        ? `${l.totalArtigos} artigos · conferida em ${leiFormatarData(l.verificadoEm)}${l.atualizadoEm ? ` · texto alterado em ${leiFormatarData(l.atualizadoEm)}` : ''}`
                        : 'Sem texto carregado ainda'}</span>
                    ${l.erro ? `<span class="admin-acesso-meta lei-erro-admin">⚠ ${escaparHtml(l.erro)}</span>` : ''}
                </div>
                <button type="button" class="btn-secundario" data-lei="${escaparHtml(l.id)}" onclick="adminLeiAtualizar(this)">Atualizar agora</button>
                <label class="btn-secundario" for="admin-lei-arq-${escaparHtml(l.id)}" title="Salve a página do Planalto no navegador e envie o arquivo aqui">Enviar HTML</label>
                <input type="file" id="admin-lei-arq-${escaparHtml(l.id)}" class="arquivo-input-oculto" accept=".htm,.html,text/html" data-lei="${escaparHtml(l.id)}" onchange="adminLeiEnviarHtml(this)">
            </div>`).join('');
    } catch (err) {
        lista.innerHTML = '<p class="config-texto-ajuda">Não foi possível carregar a situação das leis agora.</p>';
    }
}

function textoResultadoLei(r) {
    if (r.ok) return r.mudancas ? `Atualizada! ${r.mudancas} artigo(s) com mudança.` : 'Conferida: o texto já está igual ao do Planalto.';
    return `Não foi possível atualizar: ${(r.motivos || [r.error || 'erro desconhecido']).join('; ')}`;
}

async function adminLeiAtualizar(btn) {
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = 'Baixando…';
    try {
        const res = await fetch(`/api/admin/leis/${encodeURIComponent(btn.dataset.lei)}/atualizar`, { method: 'POST' });
        alert(textoResultadoLei(await res.json()));
    } catch (err) {
        alert('Não foi possível falar com o servidor agora.');
    }
    btn.disabled = false;
    btn.textContent = original;
    carregarAdminLeis();
}

// Testa de quais jeitos o servidor consegue falar com o Planalto (leva ~15 s, pausa entre os testes).
async function adminTestarPlanalto(btn) {
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = 'Testando… (uns 15 s)';
    try {
        const res = await fetch('/api/admin/leis-testar-conexao', { method: 'POST' });
        const d = await res.json();
        if (d.success === false) throw new Error(d.error || 'erro');
        alert('Teste de conexão com o Planalto:\n\n' + d.resultados.map(r =>
            r.ok ? `✅ ${r.nome}: ${r.bytes} bytes — "${r.inicio}"` : `❌ ${r.nome}: ${r.erro}`).join('\n'));
    } catch (err) {
        alert('Não foi possível rodar o teste agora.');
    }
    btn.disabled = false;
    btn.textContent = original;
}

async function adminLeiEnviarHtml(input) {
    const arquivo = input.files && input.files[0];
    if (!arquivo) return;
    try {
        // UTF-8 se for válido (salvo pelo navegador); senão Windows-1252 (original do Planalto).
        const bytes = await arquivo.arrayBuffer();
        let html;
        try { html = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch (err) { html = new TextDecoder('windows-1252').decode(bytes); }
        const res = await fetch(`/api/admin/leis/${encodeURIComponent(input.dataset.lei)}/html`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html })
        });
        const d = await res.json();
        alert(d.success === false ? (d.error || 'Não foi possível enviar.') : textoResultadoLei(d));
    } catch (err) {
        alert('Não foi possível enviar o arquivo agora.');
    }
    input.value = '';
    carregarAdminLeis();
}

async function carregarAdminUso() {
    const lista = document.getElementById('admin-uso-lista');
    const negados = document.getElementById('admin-negados-lista');
    if (!lista || !negados) return;
    try {
        const res = await fetch('/api/admin/uso');
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        lista.innerHTML = d.pessoas.map(p => {
            if (!p.jaEntrou) return `<div class="admin-acesso-linha"><div class="admin-acesso-info"><span class="admin-acesso-email">${escaparHtml(p.email)}</span><span class="admin-acesso-meta">Ainda não entrou</span></div></div>`;
            const abas = p.abasTop.map(x => `${NOMES_PAGINAS[x.pagina] || x.pagina} (${x.vezes})`).join(', ') || '—';
            const ultimo = p.ultimoAcesso ? new Date(p.ultimoAcesso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
            return `
                <div class="admin-acesso-linha">
                    <div class="admin-acesso-info">
                        <span class="admin-acesso-email">${escaparHtml(p.nome || p.email)}${p.admin ? ' <span class="admin-acesso-tag">Admin</span>' : ''}</span>
                        <span class="admin-acesso-meta">${escaparHtml(p.email)}</span>
                        <span class="admin-acesso-meta">Acessos: ${p.acessos7} em 7 dias · ${p.acessos30} em 30 dias · ${p.diasAtivos30} dias ativos · último: ${ultimo}</span>
                        <span class="admin-acesso-meta">Abas mais usadas: ${escaparHtml(abas)}</span>
                        <span class="admin-acesso-meta">Estudo: ${p.sessoes30} sessões (${formatarDuracaoCurta(p.segundosEstudados30)}) · IA este mês: ${Number(p.tokensIa).toLocaleString('pt-BR')} tokens</span>
                    </div>
                </div>`;
        }).join('') || '<p class="config-texto-ajuda">Nada por aqui ainda.</p>';

        negados.innerHTML = d.negados.length ? d.negados.map(n => `
            <div class="admin-acesso-linha">
                <div class="admin-acesso-info">
                    <span class="admin-acesso-email">${escaparHtml(n.email)}</span>
                    <span class="admin-acesso-meta">${escaparHtml(n.nome)} · ${n.tentativas} tentativa(s) · última em ${new Date(n.ultimaEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <button type="button" data-email="${escaparHtml(n.email)}" onclick="liberarNegado(this.dataset.email)">Liberar</button>
                <button type="button" class="btn-secundario" data-email="${escaparHtml(n.email)}" onclick="descartarNegado(this.dataset.email)">Descartar</button>
            </div>`).join('') : '<p class="config-texto-ajuda">Ninguém tentou entrar sem estar na lista.</p>';
    } catch (err) {
        console.error('Erro ao carregar uso:', err);
        lista.innerHTML = '<p class="config-texto-ajuda">Não foi possível carregar as estatísticas agora.</p>';
    }
}

async function liberarNegado(email) {
    if (!email) return;
    try {
        const res = await fetch('/api/admin/acessos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        await abrirAdmin();
    } catch (err) {
        mostrarErroAdmin(err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível liberar agora.');
    }
}

async function descartarNegado(email) {
    if (!email) return;
    await fetch('/api/admin/negados', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }).catch(() => {});
    await carregarAdminUso();
}

async function carregarAdminSugestoes() {
    const lista = document.getElementById('admin-sugestoes-lista');
    if (!lista) return;
    try {
        const res = await fetch('/api/admin/sugestoes');
        const d = await res.json();
        if (!d.success) throw new Error('Falha');
        atualizarBadgeAdmin(d.sugestoes.filter(s => s.status === 'nova').length);
        lista.innerHTML = d.sugestoes.length ? d.sugestoes.map(s => `
            <div class="admin-acesso-linha sugestao-linha">
                <div class="admin-acesso-info">
                    <span class="admin-acesso-email">${NOMES_TIPO_SUGESTAO[s.tipo] || s.tipo}${s.pagina ? ' · ' + escaparHtml(NOMES_PAGINAS[s.pagina] || s.pagina) : ''}</span>
                    <span class="sugestao-texto">${escaparHtml(s.texto)}</span>
                    <span class="admin-acesso-meta">${escaparHtml(s.nome || s.email)} · ${new Date(s.criadoEm).toLocaleDateString('pt-BR')}</span>
                </div>
                <select class="sugestao-status" data-id="${escaparHtml(s.id)}" onchange="mudarStatusSugestao(this.dataset.id, this.value)">
                    ${Object.entries(NOMES_STATUS_SUGESTAO).map(([k, v]) => `<option value="${k}"${k === s.status ? ' selected' : ''}>${v}</option>`).join('')}
                </select>
            </div>`).join('') : '<p class="config-texto-ajuda">Nenhuma sugestão ainda.</p>';
    } catch (err) {
        lista.innerHTML = '<p class="config-texto-ajuda">Não foi possível carregar as sugestões agora.</p>';
    }
}

async function mudarStatusSugestao(id, status) {
    try {
        const res = await fetch(`/api/admin/sugestoes/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
        const d = await res.json();
        if (d.success) atualizarBadgeAdmin(d.sugestoesNovas || 0);
    } catch (err) {
        console.error('Erro ao mudar status da sugestão:', err);
    }
}

// --- Sugestões (todos os usuários) ---
async function abrirSugestoes() {
    const sel = document.getElementById('sug-pagina');
    if (sel && !sel.options.length) {
        const paginas = ['resumo', 'edital', 'estudos', 'flashcards', 'questoes', 'leis', 'jogo', 'estatisticas', 'analise', 'conquistas', 'geral', 'configuracoes'];
        sel.innerHTML = paginas.map(p => `<option value="${p}">${NOMES_PAGINAS[p]}</option>`).join('');
    }
    aoMudarTipoSugestao();
    contarTextoSugestao();
    const lista = document.getElementById('sug-minhas-lista');
    if (!lista) return;
    try {
        const res = await fetch('/api/sugestoes');
        const d = await res.json();
        if (!d.success) throw new Error('Falha');
        lista.innerHTML = d.sugestoes.length ? d.sugestoes.map(s => `
            <div class="admin-acesso-linha sugestao-linha">
                <div class="admin-acesso-info">
                    <span class="admin-acesso-email">${NOMES_TIPO_SUGESTAO[s.tipo] || s.tipo}${s.pagina ? ' · ' + escaparHtml(NOMES_PAGINAS[s.pagina] || s.pagina) : ''}</span>
                    <span class="sugestao-texto">${escaparHtml(s.texto)}</span>
                </div>
                <span class="admin-acesso-tag">${NOMES_STATUS_SUGESTAO[s.status] || s.status}</span>
            </div>`).join('') : '<p class="config-texto-ajuda">Você ainda não enviou nenhuma sugestão.</p>';
    } catch (err) {
        lista.innerHTML = '<p class="config-texto-ajuda">Não foi possível carregar suas sugestões agora.</p>';
    }
}

// "Página nova" e "Outra ideia" não se referem a uma página existente.
function aoMudarTipoSugestao() {
    const tipo = document.getElementById('sug-tipo')?.value;
    const bloco = document.getElementById('sug-pagina-bloco');
    if (bloco) bloco.style.display = (tipo === 'alterar' || tipo === 'remover') ? '' : 'none';
}

function contarTextoSugestao() {
    const t = document.getElementById('sug-texto');
    const c = document.getElementById('sug-contador');
    if (t && c) c.textContent = `${t.value.length}/1000`;
}

async function enviarSugestao() {
    const erro = document.getElementById('sug-erro');
    const btn = document.getElementById('btn-enviar-sugestao');
    const mostrar = msg => { erro.textContent = msg; erro.style.display = msg ? 'block' : 'none'; };
    mostrar('');
    const tipo = document.getElementById('sug-tipo').value;
    const pagina = document.getElementById('sug-pagina').value;
    const texto = document.getElementById('sug-texto').value.trim();
    if (texto.length < 5) return mostrar('Descreva sua sugestão (mínimo de 5 caracteres).');
    btn.disabled = true;
    try {
        const res = await fetch('/api/sugestoes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tipo, pagina, texto }) });
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        document.getElementById('sug-texto').value = '';
        await abrirSugestoes();
        alert('Sugestão enviada! Obrigada pela ajuda 💙');
    } catch (err) {
        mostrar(err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível enviar agora.');
    } finally {
        btn.disabled = false;
    }
}

async function abrirConfiguracoes() {
    renderizarSeletorTema();
    renderizarSeletorFundo();
    sincronizarMapasPrefsUI();
    carregarUsoIaConfig();
    carregarAssinatura(false);
    const input = document.getElementById('config-apelido-input');
    if (!input) return;
    try {
        const res = await fetch('/api/auth/me');
        if (!res.ok) return;
        const dados = await res.json();
        input.value = dados.usuario?.apelido || '';
        input.placeholder = dados.usuario?.nomeGoogle ? `Ex: ${dados.usuario.nomeGoogle.split(' ')[0]}` : 'Ex: Ana';
    } catch (err) {
        console.error('Erro ao carregar perfil:', err);
    }
}

async function salvarApelido() {
    const input = document.getElementById('config-apelido-input');
    const btn = document.getElementById('btn-salvar-apelido');
    if (!input || !btn) return;
    const apelido = input.value.trim();
    const textoOriginal = btn.textContent;
    btn.disabled = true;
    try {
        const res = await fetch('/api/perfil/apelido', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ apelido })
        });
        const dados = await res.json();
        if (dados.success) {
            const nomeEl = document.getElementById('usuario-nome');
            if (nomeEl) nomeEl.textContent = dados.nome;
            btn.textContent = 'Salvo ✓';
        } else {
            btn.textContent = 'Erro ao salvar';
        }
    } catch (err) {
        console.error('Erro ao salvar apelido:', err);
        btn.textContent = 'Erro ao salvar';
    }
    setTimeout(() => { btn.textContent = textoOriginal; btn.disabled = false; }, 1600);
}

// "Importar tópicos" fica sempre minimizado por padrão dentro de
// Configurações — a pessoa clica pra abrir só quando precisa importar algo.
function alternarImportacaoEdital() {
    const conteudo = document.getElementById('conteudo-importacao-edital');
    const seta = document.getElementById('seta-importacao-edital');
    if (!conteudo) return;
    const abrindo = conteudo.style.display === 'none';
    conteudo.style.display = abrindo ? 'flex' : 'none';
    if (seta) seta.classList.toggle('aberta', abrindo);
}

// ==================================================================
// SELEÇÃO DE JOGO: ao entrar na aba "Jogo" a pessoa vê só os 3 cartões
// pra escolher; ao escolher um, perguntamos se quer contar o tempo como
// sessão de estudo e então abrimos SÓ aquele jogo (sem ver os outros 2).
// ==================================================================

// Guarda qual jogo específico está aberto no momento (null = tela geral de
// seleção). Usado pra saber se o placar deve mostrar só aquele jogo ou os 3
// somados, inclusive quando o próprio jogo avisa (postMessage) que marcou
// ponto e o placar precisa se atualizar sem trocar de tela.
let jogoAtualAberto = null;

function mostrarSelecaoJogo() {
    jogoAtualAberto = null;
    const selecao = document.getElementById('jogo-selecao-bloco');
    const frameWrap = document.getElementById('jogo-frame-wrap');
    const btnVoltar = document.getElementById('btn-voltar-jogo');
    if (selecao) selecao.style.display = 'grid';
    if (frameWrap) frameWrap.style.display = 'none';
    if (btnVoltar) btnVoltar.style.display = 'none';
    aplicarFiltroJogoNaTela();
}

function selecionarJogo(tipo) {
    // Se o cronômetro já está rodando (ou pausado, no meio de uma sessão),
    // não faz sentido perguntar se quer iniciar — abre o jogo direto.
    if (cronometroEstado.status !== 'parado') {
        abrirJogo(tipo);
        return;
    }
    jogoTipoPendente = tipo;
    document.getElementById('modal-cronometro-jogo-overlay').style.display = 'flex';
}

function confirmarCronometroJogo(iniciar) {
    document.getElementById('modal-cronometro-jogo-overlay').style.display = 'none';
    const tipo = jogoTipoPendente;
    jogoTipoPendente = null;
    if (!tipo) return;

    if (iniciar && cronometroEstado.status === 'parado') {
        iniciarCronometro();
    }
    abrirJogo(tipo);
}

function abrirJogo(tipo) {
    jogoAtualAberto = tipo;
    const iframe = document.getElementById('jogo-iframe');
    const selecao = document.getElementById('jogo-selecao-bloco');
    const frameWrap = document.getElementById('jogo-frame-wrap');
    const btnVoltar = document.getElementById('btn-voltar-jogo');
    if (iframe) iframe.setAttribute('src', `/jogo/?jogo=${tipo}`);
    if (selecao) selecao.style.display = 'none';
    if (frameWrap) frameWrap.style.display = 'block';
    if (btnVoltar) btnVoltar.style.display = 'inline-flex';
    // Dentro de um jogo específico, o placar mostra só aquele jogo — não os
    // 3 somados (isso só faz sentido na tela geral de seleção).
    carregarPontuacaoJogo(tipo);
}

function voltarSelecaoJogo() {
    mostrarSelecaoJogo();
    carregarPontuacaoJogo();
}

// ==================================================================
// PONTUAÇÃO DO JOGO (persistida no banco, por sub-jogo, nunca zerada;
// e opção de registrar o desempenho de hoje como sessão de estudo)
// ==================================================================

const NOMES_JOGO_CHECKESTUDOS = { mnemonicos: 'Mnemônicos', competencias: 'Competências', lacunas: 'Lacunas' };
const ICONES_JOGO_CHECKESTUDOS = { mnemonicos: '🧠', competencias: '⚖️', lacunas: '📜' };

// Catálogo de jogos: cada jogo pode, opcionalmente, ficar restrito a um ou
// mais planos específicos (lista de nomes de plano em "planos"). Quando
// "planos" é null/vazio o jogo é universal e aparece em qualquer filtro,
// inclusive "🌐 Geral" — que sempre mostra todos os jogos, sem exceção. Por
// enquanto, todos os jogos existentes são universais (aparecem em TRT, ENAM
// e em qualquer outro plano que for criado); no futuro um jogo novo pode já
// nascer restrito a um plano específico, bastando listar o nome dele aqui.
const CATALOGO_JOGOS = {
    mnemonicos: { planos: null },
    competencias: { planos: null },
    lacunas: { planos: null },
};

function jogoVisivelNoFiltro(tipo, filtro) {
    if (!filtro || filtro === 'geral') return true;
    const info = CATALOGO_JOGOS[tipo];
    if (!info || !info.planos || info.planos.length === 0) return true;
    return info.planos.includes(filtro);
}

// Monta as pílulas "🌐 Geral" + cada plano no cabeçalho da aba Jogo, e
// aplica o filtro escolhido aos cartões de seleção de jogo já na tela.
function renderizarFiltroJogo() {
    const row = document.getElementById('jogo-escopo-row');
    if (!row) return;
    row.innerHTML = '';

    const btnGeral = document.createElement('button');
    btnGeral.type = 'button';
    btnGeral.className = 'escopo-pill' + (jogoFiltroPlano === 'geral' ? ' ativo' : '');
    btnGeral.innerHTML = '<span class="escopo-pill-icone">🌐</span> Geral';
    btnGeral.onclick = () => definirFiltroJogo('geral');
    row.appendChild(btnGeral);

    planosDisponiveis.forEach(plano => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'escopo-pill' + (jogoFiltroPlano === plano.nome ? ' ativo' : '');
        btn.textContent = plano.nome;
        btn.onclick = () => definirFiltroJogo(plano.nome);
        row.appendChild(btn);
    });

    const nomeEl = document.getElementById('cabecalho-jogo-filtro-nome');
    if (nomeEl) nomeEl.textContent = jogoFiltroPlano === 'geral' ? 'Geral' : jogoFiltroPlano;

    aplicarFiltroJogoNaTela();
}

function definirFiltroJogo(nome) {
    jogoFiltroPlano = nome;
    localStorage.setItem('jogo_filtro_plano', jogoFiltroPlano);
    renderizarFiltroJogo();
}

function aplicarFiltroJogoNaTela() {
    document.querySelectorAll('#jogo-selecao-bloco .jogo-selecao-card').forEach(card => {
        const tipo = card.getAttribute('data-jogo');
        card.style.display = jogoVisivelNoFiltro(tipo, jogoFiltroPlano) ? '' : 'none';
    });
}

async function obterPontuacaoJogoPorTipo() {
    try {
        const res = await fetch('/jogo/api/pontuacao');
        return await res.json();
    } catch (err) {
        console.error('Erro ao carregar pontuação do jogo:', err);
        return {};
    }
}

// Um "cartão" compacto por jogo — ícone, nome, % de acerto (quando já
// houver alguma resposta) e os números de hoje/total, em vez do texto
// corrido de antes.
function construirCardPontuacaoJogo(tipo, d) {
    const totalRespostas = d.total.acertos + d.total.erros;
    const percAcerto = totalRespostas > 0 ? Math.round((d.total.acertos / totalRespostas) * 100) : null;
    const houveHoje = (d.hoje.acertos + d.hoje.erros) > 0;

    return `
        <div class="jogo-stat-card">
            <div class="jogo-stat-card-topo">
                <span class="jogo-stat-card-icone">${ICONES_JOGO_CHECKESTUDOS[tipo] || '🎮'}</span>
                <span class="jogo-stat-card-nome">${NOMES_JOGO_CHECKESTUDOS[tipo] || tipo}</span>
                ${percAcerto !== null ? `<span class="jogo-stat-card-perc">${percAcerto}%</span>` : ''}
            </div>
            <div class="jogo-stat-card-linha">
                <span class="jogo-stat-card-acerto">✅ ${d.total.acertos}</span>
                <span class="jogo-stat-card-erro">❌ ${d.total.erros}</span>
            </div>
            ${houveHoje ? `<div class="jogo-stat-card-hoje">hoje: ✅ ${d.hoje.acertos} &middot; ❌ ${d.hoje.erros}</div>` : ''}
        </div>
    `;
}

// filtroTipo: quando informado ('mnemonicos'|'competencias'|'lacunas'), mostra
// só o placar daquele jogo (usado quando um jogo específico está aberto).
// Sem filtro, mostra os 3 jogos juntos (tela geral de seleção).
async function carregarPontuacaoJogo(filtroTipo) {
    const dados = await obterPontuacaoJogoPorTipo();
    const el = document.getElementById('jogo-pontuacao-resumo');
    if (!el) return;

    const tipos = filtroTipo ? [filtroTipo] : Object.keys(NOMES_JOGO_CHECKESTUDOS);
    el.innerHTML = tipos.map(tipo => {
        const d = dados[tipo] || { total: { acertos: 0, erros: 0 }, hoje: { acertos: 0, erros: 0 } };
        return construirCardPontuacaoJogo(tipo, d);
    }).join('');
}

// O jogo (dentro do iframe) avisa por postMessage sempre que uma rodada é
// registrada, pra esse resumo — mostrado uma única vez, aqui fora do
// iframe — atualizar na hora, sem esperar o usuário trocar de aba. Respeita
// o filtro do jogo atualmente aberto, se houver um.
window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    if (event.data && event.data.tipo === 'jogo-pontuacao-atualizada') {
        carregarPontuacaoJogo(jogoAtualAberto || undefined);
    }
});

// Abre o modal de finalizar sessão já com o tipo "Jogo" e o desempenho
// de HOJE (somado entre os 3 sub-jogos) preenchido, para o usuário só
// ajustar a duração e salvar.
async function registrarSessaoDoJogo() {
    if (tiposEstudoDisponiveis.length === 0) await carregarTiposEstudo();
    const tipoJogo = tiposEstudoDisponiveis.find(t => t.nome === 'Jogo');

    abrirModalSessao();

    if (tipoJogo) {
        tipoEstudoSelecionadoId = tipoJogo._id;
        renderizarChipsTipos();
        atualizarCampoExtra();
    }

    const dados = await obterPontuacaoJogoPorTipo();
    const acertosHoje = Object.values(dados).reduce((s, d) => s + (d.hoje?.acertos || 0), 0);
    const errosHoje = Object.values(dados).reduce((s, d) => s + (d.hoje?.erros || 0), 0);
    document.getElementById('sessao-acertos').value = acertosHoje || '';
    document.getElementById('sessao-erros').value = errosHoje || '';
    document.getElementById('sessao-observacoes').value = 'Sessão registrada a partir do jogo (Estuda TRT) — desempenho de hoje.';
    atualizarResultadoQuestoes();
}

// ==================================================================
// VIEW: ESTATÍSTICAS (gráficos por matéria, por jogo, por plano de
// estudos e evolução de questões resolvidas — usando Chart.js)
// ==================================================================

let graficosEstatisticas = {}; // id curto -> instância Chart.js ativa (destruída antes de redesenhar)
let sessoesEstatisticasCache = []; // todas as sessões, de todos os planos

// Filtro de data da aba Estatísticas: "dia" (hoje), "semana" (semana atual,
// de segunda a domingo), "mes" (mês atual, do dia 1 ao último dia) ou "intervalo" (datas escolhidas pela
// pessoa). Persistido, pra manter a escolha entre visitas à aba.
let filtroEstatisticasAtivo = localStorage.getItem('estat_filtro') || 'mes';
let filtroEstatisticasIntervalo = {
    inicio: localStorage.getItem('estat_intervalo_inicio') || '',
    fim: localStorage.getItem('estat_intervalo_fim') || ''
};

// Lê uma cor do tema atual (CSS custom property), pra os gráficos
// acompanharem tema claro/escuro e as cores de fundo escolhidas.
function corCssVar(nome, fallback) {
    const valor = getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
    return valor || fallback;
}

function destruirGraficoEstatistica(id) {
    if (graficosEstatisticas[id]) {
        graficosEstatisticas[id].destroy();
        delete graficosEstatisticas[id];
    }
}

// Calcula o intervalo [inicio, fim] (objetos Date) de acordo com o filtro
// ativo. "Semana" e "Mês" são períodos de CALENDÁRIO (semana e mês atuais) — as
// janelas móveis de 7/30 dias ficam só no gráfico do Resumo.
function obterIntervaloFiltroEstatisticas() {
    const agora = new Date();
    const fimPadrao = new Date(agora);
    fimPadrao.setHours(23, 59, 59, 999);

    if (filtroEstatisticasAtivo === 'dia') {
        const inicio = new Date(agora);
        inicio.setHours(0, 0, 0, 0);
        return { inicio, fim: fimPadrao };
    }
    if (filtroEstatisticasAtivo === 'semana') {
        // Semana atual: segunda-feira (início) até domingo (fim).
        const inicio = new Date(agora);
        inicio.setDate(inicio.getDate() - ((inicio.getDay() + 6) % 7));
        inicio.setHours(0, 0, 0, 0);
        const fim = new Date(inicio);
        fim.setDate(fim.getDate() + 6);
        fim.setHours(23, 59, 59, 999);
        return { inicio, fim };
    }
    if (filtroEstatisticasAtivo === 'intervalo') {
        const inicio = filtroEstatisticasIntervalo.inicio
            ? new Date(`${filtroEstatisticasIntervalo.inicio}T00:00:00`)
            : new Date(agora.getTime() - 29 * 24 * 60 * 60 * 1000);
        const fim = filtroEstatisticasIntervalo.fim
            ? new Date(`${filtroEstatisticasIntervalo.fim}T23:59:59`)
            : fimPadrao;
        return { inicio, fim };
    }
    // 'mes' (padrão): do dia 1 ao último dia do mês atual.
    const inicio = new Date(agora.getFullYear(), agora.getMonth(), 1, 0, 0, 0, 0);
    const fim = new Date(agora.getFullYear(), agora.getMonth() + 1, 0, 23, 59, 59, 999);
    return { inicio, fim };
}

// Sessões (de todos os planos) que caem dentro do intervalo escolhido —
// usada pelos gráficos de matéria e de plano de estudos.
function sessoesEstatisticasFiltradas() {
    const { inicio, fim } = obterIntervaloFiltroEstatisticas();
    return sessoesEstatisticasCache.filter(s => {
        const d = new Date(s.fim);
        return d >= inicio && d <= fim;
    });
}

function textoPeriodoFiltroEstatisticas() {
    const { inicio, fim } = obterIntervaloFiltroEstatisticas();
    const fmt = (d) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    if (filtroEstatisticasAtivo === 'dia') return 'Hoje';
    if (filtroEstatisticasAtivo === 'semana') return `Semana atual (${fmt(inicio)} a ${fmt(fim)})`;
    if (filtroEstatisticasAtivo === 'mes') return `Mês atual (${inicio.toLocaleDateString('pt-BR', { month: 'long' })})`;
    return `De ${fmt(inicio)} até ${fmt(fim)}`;
}

// Sincroniza os pills e os campos de data com o filtro salvo — chamada ao
// abrir a aba (os botões existem na primeira renderização do HTML, então
// não precisam ser recriados via JS, só marcados como ativo/inativo).
function inicializarFiltroEstatisticasUI() {
    document.querySelectorAll('#estat-filtro-row .escopo-pill[data-filtro]').forEach(btn => {
        btn.classList.toggle('ativo', btn.dataset.filtro === filtroEstatisticasAtivo);
    });
    const intervaloBox = document.getElementById('estat-filtro-intervalo');
    if (intervaloBox) intervaloBox.style.display = filtroEstatisticasAtivo === 'intervalo' ? 'flex' : 'none';
    const inicioInput = document.getElementById('estat-intervalo-inicio');
    const fimInput = document.getElementById('estat-intervalo-fim');
    if (inicioInput) inicioInput.value = filtroEstatisticasIntervalo.inicio || '';
    if (fimInput) fimInput.value = filtroEstatisticasIntervalo.fim || '';
}

function definirFiltroEstatisticas(filtro) {
    filtroEstatisticasAtivo = filtro;
    localStorage.setItem('estat_filtro', filtro);
    inicializarFiltroEstatisticasUI();
    renderizarGraficosComFiltroEstatisticas();
}

function atualizarIntervaloEstatisticas() {
    const inicioInput = document.getElementById('estat-intervalo-inicio');
    const fimInput = document.getElementById('estat-intervalo-fim');
    filtroEstatisticasIntervalo.inicio = inicioInput ? inicioInput.value : '';
    filtroEstatisticasIntervalo.fim = fimInput ? fimInput.value : '';
    localStorage.setItem('estat_intervalo_inicio', filtroEstatisticasIntervalo.inicio);
    localStorage.setItem('estat_intervalo_fim', filtroEstatisticasIntervalo.fim);
    if (filtroEstatisticasAtivo === 'intervalo') renderizarGraficosComFiltroEstatisticas();
}

// Os gráficos afetados pelo filtro de data (matéria, plano de estudos e
// evolução).
function renderizarGraficosComFiltroEstatisticas() {
    renderizarGraficoEstatMaterias();
    renderizarGraficoEstatPlanos();
    renderizarGraficoEstatEvolucao();
}

// "Ritmo médio de leitura" (saiu do Resumo): tempo médio por página lida.
function renderizarRitmoLeituraEstatisticas() {
    const grid = document.getElementById('estat-ritmo-grid');
    if (!grid) return;
    let seg = 0, pag = 0;
    sessoesEstatisticasCache.forEach(s => {
        if (s.paginasLidas !== null && s.paginasLidas !== undefined) {
            seg += s.duracaoSegundos || 0;
            pag += s.paginasLidas;
        }
    });
    if (pag <= 0) { grid.style.display = 'none'; grid.innerHTML = ''; return; }
    grid.style.display = '';
    grid.innerHTML = `
        <div class="stat-card stat-card-destaque">
            <span class="stat-card-label">Ritmo médio de leitura</span>
            <span class="stat-card-valor stat-card-valor-texto">${formatarRitmo(seg / pag)}</span>
        </div>`;
}

async function carregarEstatisticas() {
    try {
        const resSessoes = await fetch('/api/sessoes?limite=3000');
        sessoesEstatisticasCache = await resSessoes.json();
        if (Object.keys(materiasCores).length === 0) await carregarMateriasCores();

        const vazio = document.getElementById('estat-vazio');
        if (vazio) vazio.style.display = sessoesEstatisticasCache.length > 0 ? 'none' : 'block';

        inicializarFiltroEstatisticasUI();
        renderizarGraficoEstatMaterias();
        renderizarGraficoEstatPlanos();
        renderizarGraficoEstatEvolucao();

        // Blocos que antes ficavam no Resumo. As funções leem sessoesCache;
        // aqui usamos TODAS as sessões (a aba Estatísticas não tem escopo de
        // plano). O Resumo e o Estudos recarregam sessoesCache ao serem abertos.
        sessoesCache = sessoesEstatisticasCache;
        renderizarRitmoLeituraEstatisticas();
        renderizarGraficoMateriasEmpilhado();
        renderizarGraficoTiposEmpilhado();
        renderizarIndicadoresMaterias();

        const prefs = lerMapasPrefs();
        const mostrar = (id, ligado) => {
            const el = document.getElementById(id);
            if (el) el.style.display = ligado ? '' : 'none';
        };
        mostrar('estat-bloco-mapa-sessoes', prefs.sessoes);
        mostrar('estat-bloco-mapa-questoes', prefs.questoes);
        mostrar('estat-bloco-mapa-flashcards', prefs.flashcards);
        if (prefs.sessoes) renderizarMapaDificuldades();
        if (prefs.questoes) renderizarMapaDificuldadesQuestoes();
        if (prefs.flashcards) renderizarMapaDificuldadesFlashcards();
    } catch (err) {
        console.error('Erro ao carregar estatísticas:', err);
    }
}

// ===================== ANÁLISE DE DESEMPENHO =====================

let analiseDesempenhoCache = null;

async function carregarAnaliseDesempenho() {
    try {
        const res = await fetch('/api/analise-desempenho');
        const dados = await res.json();
        analiseDesempenhoCache = dados;
        renderizarAnaliseDesempenho(dados);
    } catch (err) {
        console.error('Erro ao carregar análise de desempenho:', err);
    }
}

function formatarMinutosAnalise(min) {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    if (h === 0) return `${m}min`;
    if (m === 0) return `${h}h`;
    return `${h}h${String(m).padStart(2, '0')}`;
}

// Verde/âmbar/vermelho por faixa — mesma lógica visual da barra de
// contagem "revisar" (âmbar) e "sucesso" (verde) já usadas no resto do app.
function corPorTaxaAcerto(pct) {
    if (pct >= 75) return corCssVar('--success', '#16a34a');
    if (pct >= 60) return '#d97706';
    return '#dc2626';
}

function formatarAtualizadaEmAnalise(data) {
    const diffMin = Math.floor((Date.now() - data.getTime()) / 60000);
    if (diffMin < 1) return 'agora mesmo';
    if (diffMin < 60) return `há ${diffMin} min`;
    const horas = Math.floor(diffMin / 60);
    if (horas < 24) return `há ${horas}h`;
    const dias = Math.floor(horas / 24);
    return `há ${dias} dia${dias === 1 ? '' : 's'}`;
}

function renderizarAnaliseDesempenho(dados) {
    const { resumo, analise, geradoEm } = dados;

    const temDados = resumo.tempoPorMateria.length > 0 || resumo.cartoesMaisDificeis.length > 0;
    const vazioEl = document.getElementById('analise-vazio');
    if (vazioEl) vazioEl.style.display = temDados ? 'none' : 'block';

    const metaEl = document.getElementById('analise-meta');
    if (metaEl) {
        metaEl.textContent = geradoEm
            ? `Atualizada ${formatarAtualizadaEmAnalise(new Date(geradoEm))}`
            : 'Ainda não gerada — clique em "Atualizar análise"';
    }

    const gridInsights = document.getElementById('analise-insights-grid');
    if (analise) {
        if (gridInsights) gridInsights.style.display = 'grid';
        preencherListaInsightAnalise('analise-lista-fortes', analise.pontosFortes);
        preencherListaInsightAnalise('analise-lista-atencao', analise.pontosAtencao);
        preencherListaInsightAnalise('analise-lista-foco', analise.focoRecomendado);
    } else if (gridInsights) {
        gridInsights.style.display = 'none';
    }

    const statGrid = document.getElementById('analise-stat-grid');
    if (statGrid) {
        const deltaMin = resumo.minutosUltimos7Dias - resumo.minutos7DiasAnteriores;
        const deltaTexto = deltaMin === 0 ? '' : `${deltaMin > 0 ? '+' : '-'}${formatarMinutosAnalise(Math.abs(deltaMin))} vs. semana passada`;
        const mediaAcerto = resumo.acertoPorMateria.length
            ? Math.round(resumo.acertoPorMateria.reduce((s, m) => s + m.taxaAcerto, 0) / resumo.acertoPorMateria.length)
            : null;

        statGrid.innerHTML = `
            <div class="stat-card">
                <span class="stat-card-label">Tempo estudado (7 dias)</span>
                <span class="stat-card-valor">${formatarMinutosAnalise(resumo.minutosUltimos7Dias)}</span>
                ${deltaTexto ? `<span class="stat-card-extra">${deltaTexto}</span>` : ''}
            </div>
            <div class="stat-card">
                <span class="stat-card-label">Sequência de estudo</span>
                <span class="stat-card-valor">${resumo.streakDias} dia${resumo.streakDias === 1 ? '' : 's'}</span>
            </div>
            <div class="stat-card">
                <span class="stat-card-label">Acerto médio em questões</span>
                <span class="stat-card-valor">${mediaAcerto !== null ? mediaAcerto + '%' : '—'}</span>
            </div>
            <div class="stat-card">
                <span class="stat-card-label">Revisões em dia</span>
                <span class="stat-card-valor">${resumo.percentualRevisoesEmDia !== null ? resumo.percentualRevisoesEmDia + '%' : '—'}</span>
            </div>
        `;
    }

    renderizarGraficoAnaliseTempo(resumo.tempoPorMateria);
    renderizarGraficoAnaliseAcerto(resumo.acertoPorMateria);
    renderizarAnaliseDificeis(resumo.cartoesMaisDificeis);
    renderizarAnaliseCobertura(resumo.coberturaEdital);
}

function preencherListaInsightAnalise(id, itens) {
    const el = document.getElementById(id);
    if (!el) return;
    if (!itens || itens.length === 0) {
        el.innerHTML = '<li class="analise-insight-vazio">Nada relevante por aqui ainda.</li>';
        return;
    }
    el.innerHTML = itens.map(txt => `<li>${escaparHtml(txt)}</li>`).join('');
}

function renderizarGraficoAnaliseTempo(lista) {
    const canvas = document.getElementById('chart-analise-tempo');
    if (!canvas || typeof Chart === 'undefined') return;
    destruirGraficoEstatistica('analiseTempo');
    if (!lista || lista.length === 0) return;

    graficosEstatisticas.analiseTempo = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: lista.map(x => x.materia),
            datasets: [{
                data: lista.map(x => x.minutos),
                backgroundColor: corCssVar('--primary', '#2563eb'),
                borderRadius: 4,
                maxBarThickness: 22
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: ctx => formatarMinutosAnalise(ctx.parsed.x) } }
            },
            scales: {
                x: {
                    ticks: { color: corCssVar('--text-faint', '#94a3b8'), callback: v => formatarMinutosAnalise(v) },
                    grid: { color: corCssVar('--border', '#e5e9f2') }
                },
                y: { ticks: { color: corCssVar('--text', '#0f172a') }, grid: { display: false } }
            }
        }
    });
}

function renderizarGraficoAnaliseAcerto(lista) {
    const canvas = document.getElementById('chart-analise-acerto');
    if (!canvas || typeof Chart === 'undefined') return;
    destruirGraficoEstatistica('analiseAcerto');
    if (!lista || lista.length === 0) return;

    graficosEstatisticas.analiseAcerto = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: lista.map(x => x.materia),
            datasets: [{
                data: lista.map(x => x.taxaAcerto),
                backgroundColor: lista.map(x => corPorTaxaAcerto(x.taxaAcerto)),
                borderRadius: 4,
                maxBarThickness: 22
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: ctx => `${ctx.parsed.x}% de acerto` } }
            },
            scales: {
                x: {
                    min: 0, max: 100,
                    ticks: { color: corCssVar('--text-faint', '#94a3b8'), callback: v => v + '%' },
                    grid: { color: corCssVar('--border', '#e5e9f2') }
                },
                y: { ticks: { color: corCssVar('--text', '#0f172a') }, grid: { display: false } }
            }
        }
    });
}

function renderizarAnaliseDificeis(lista) {
    const el = document.getElementById('analise-dificeis-lista');
    if (!el) return;
    if (!lista || lista.length === 0) {
        el.innerHTML = '<div class="analise-lista-vazia">Ainda não há cartões respondidos o suficiente pra apontar dificuldades.</div>';
        return;
    }
    el.innerHTML = lista.map(c => `
        <div class="analise-dificil-item">
            <span class="analise-dificil-ponto" style="background:${corPorTaxaAcerto(100 - c.taxaErroPct)}"></span>
            <div class="analise-dificil-texto">
                <span class="analise-dificil-topico">${escaparHtml(c.topico)}</span>
                <span class="analise-dificil-materia">${escaparHtml(c.materia)}</span>
            </div>
            <span class="analise-dificil-taxa">${c.taxaErroPct}%</span>
        </div>
    `).join('');
}

function renderizarAnaliseCobertura(lista) {
    const el = document.getElementById('analise-cobertura-lista');
    if (!el) return;
    if (!lista || lista.length === 0) {
        el.innerHTML = '<div class="analise-lista-vazia">Vincule tópicos do edital às suas sessões pra ver a cobertura aqui.</div>';
        return;
    }
    el.innerHTML = lista.map(c => `
        <div class="analise-cobertura-item">
            <div class="analise-cobertura-topo">
                <span>${escaparHtml(c.materia)}</span>
                <span>${c.percentualConcluido}%</span>
            </div>
            <div class="analise-meter"><div class="analise-meter-fill" style="width:${c.percentualConcluido}%"></div></div>
        </div>
    `).join('');
}

async function gerarAnaliseDesempenho() {
    const btn = document.getElementById('btn-analise-atualizar');
    const metaEl = document.getElementById('analise-meta');
    if (btn) { btn.disabled = true; btn.textContent = 'Gerando...'; }
    if (metaEl) metaEl.textContent = 'Analisando seu desempenho... isso pode levar alguns segundos.';

    try {
        const res = await fetch('/api/analise-desempenho/gerar', { method: 'POST' });
        const resultado = await res.json();

        if (!resultado.success) {
            alert(resultado.error || 'Não foi possível gerar a análise agora.');
            if (metaEl) {
                metaEl.textContent = analiseDesempenhoCache?.geradoEm
                    ? `Atualizada ${formatarAtualizadaEmAnalise(new Date(analiseDesempenhoCache.geradoEm))}`
                    : 'Ainda não gerada — clique em "Atualizar análise"';
            }
            return;
        }

        analiseDesempenhoCache = resultado;
        renderizarAnaliseDesempenho(resultado);
    } catch (err) {
        console.error('Erro ao gerar análise de desempenho:', err);
        alert('Não foi possível gerar a análise agora.');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Atualizar análise'; }
    }
}

// Doughnut: tempo de estudo (minutos) distribuído por matéria — mesma
// distribuição igualitária usada no Resumo (distribuirSegundosPorMateria).
function renderizarGraficoEstatMaterias() {
    const canvas = document.getElementById('chart-estat-materias');
    if (!canvas || typeof Chart === 'undefined') return;
    destruirGraficoEstatistica('materias');

    const subEl = document.getElementById('estat-materias-sub');
    if (subEl) subEl.textContent = `Distribuição do tempo estudado — ${textoPeriodoFiltroEstatisticas()}`;

    const porMateria = {};
    let semMateriaSegundos = 0;
    sessoesEstatisticasFiltradas().forEach(s => {
        const partes = distribuirSegundosPorMateria(s);
        const materias = Object.keys(partes);
        if (materias.length === 0) {
            semMateriaSegundos += s.duracaoSegundos;
        } else {
            materias.forEach(m => { porMateria[m] = (porMateria[m] || 0) + partes[m]; });
        }
    });

    // Tempo total do período (adendo abaixo do gráfico, não faz parte dele).
    const totalEl = document.getElementById('estat-materias-total');
    if (totalEl) {
        const totalSeg = sessoesEstatisticasFiltradas().reduce((soma, s) => soma + (s.duracaoSegundos || 0), 0);
        totalEl.innerHTML = `⏱ Tempo total: <strong>${formatarDuracaoCurta(totalSeg)}</strong>`;
    }

    const entradas = Object.entries(porMateria).sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (semMateriaSegundos > 0) entradas.push(['Sem matéria vinculada', semMateriaSegundos]);
    const corTexto = corCssVar('--text-muted', '#64748b');

    graficosEstatisticas.materias = new Chart(canvas, {
        type: 'doughnut',
        data: {
            labels: entradas.map(([m]) => m),
            datasets: [{
                data: entradas.map(([, seg]) => Math.round(seg / 60)),
                backgroundColor: entradas.map(([m]) => m === 'Sem matéria vinculada' ? '#cbd5e1' : corDaMateria(m)),
                borderColor: corCssVar('--card', '#fff'),
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom', labels: { color: corTexto, boxWidth: 12, font: { size: 11 } } },
                tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${ctx.parsed} min` } }
            }
        }
    });
}

// Barras + linha (eixos duplos): questões resolvidas e % de acerto, por
// plano de estudos (edital) — pra comparar o desempenho entre planos.
function renderizarGraficoEstatPlanos() {
    const canvas = document.getElementById('chart-estat-planos');
    if (!canvas || typeof Chart === 'undefined') return;
    destruirGraficoEstatistica('planos');

    const subEl = document.getElementById('estat-planos-sub');
    if (subEl) subEl.textContent = `Questões resolvidas e % de acerto por edital — ${textoPeriodoFiltroEstatisticas()}`;

    const nomesPlanos = planosDisponiveis.map(p => p.nome);
    const porPlano = {};
    nomesPlanos.forEach(nome => { porPlano[nome] = { acertos: 0, erros: 0 }; });
    sessoesEstatisticasFiltradas().forEach(s => {
        if (!s.plano || !(s.plano in porPlano)) return;
        porPlano[s.plano].acertos += s.acertos || 0;
        porPlano[s.plano].erros += s.erros || 0;
    });

    const corTexto = corCssVar('--text-muted', '#64748b');
    const corGrade = corCssVar('--border', '#e2e8f0');
    const corPrimaria = corCssVar('--primary', '#2563eb');

    graficosEstatisticas.planos = new Chart(canvas, {
        data: {
            labels: nomesPlanos,
            datasets: [
                {
                    type: 'bar',
                    label: 'Questões resolvidas',
                    data: nomesPlanos.map(n => porPlano[n].acertos + porPlano[n].erros),
                    backgroundColor: corPrimaria,
                    borderRadius: 4,
                    yAxisID: 'y'
                },
                {
                    type: 'line',
                    label: '% de acerto',
                    data: nomesPlanos.map(n => {
                        const total = porPlano[n].acertos + porPlano[n].erros;
                        return total > 0 ? Math.round((porPlano[n].acertos / total) * 100) : null;
                    }),
                    borderColor: '#f59e0b',
                    backgroundColor: '#f59e0b',
                    yAxisID: 'y1',
                    tension: 0.3,
                    spanGaps: true
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'bottom', labels: { color: corTexto, boxWidth: 12, font: { size: 11 } } } },
            scales: {
                x: { ticks: { color: corTexto, font: { size: 11 } }, grid: { display: false } },
                y: { beginAtZero: true, position: 'left', ticks: { color: corTexto, precision: 0 }, grid: { color: corGrade } },
                y1: { beginAtZero: true, max: 100, position: 'right', ticks: { color: corTexto, callback: (v) => v + '%' }, grid: { display: false } }
            }
        }
    });
}

// Monta os "baldes" (buckets) de tempo pra distribuir as sessões no gráfico
// de evolução, adaptando o agrupamento ao tamanho do período escolhido no
// filtro: um dia só vira horas, um intervalo curto vira dias, um intervalo
// longo vira semanas (senão o gráfico fica com barras demais pra caber).
function gerarBucketsEvolucaoEstatisticas(inicio, fim) {
    const umDiaMs = 24 * 60 * 60 * 1000;
    const spanDias = (fim - inicio) / umDiaMs;
    const buckets = [];

    if (spanDias <= 1.5) {
        for (let h = 0; h < 24; h++) {
            const ini = new Date(inicio);
            ini.setHours(h, 0, 0, 0);
            const fimH = new Date(ini.getTime() + 60 * 60 * 1000);
            buckets.push({ inicio: ini, fim: fimH, label: `${String(h).padStart(2, '0')}h`, acertos: 0, erros: 0 });
        }
        return buckets;
    }

    if (spanDias <= 60) {
        const totalDias = Math.ceil(spanDias) + 1;
        for (let i = 0; i < totalDias; i++) {
            const ini = new Date(inicio.getTime() + i * umDiaMs);
            ini.setHours(0, 0, 0, 0);
            const fimD = new Date(ini.getTime() + umDiaMs);
            buckets.push({ inicio: ini, fim: fimD, label: ini.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), acertos: 0, erros: 0 });
        }
        return buckets;
    }

    const totalSemanas = Math.ceil(spanDias / 7) + 1;
    for (let i = 0; i < totalSemanas; i++) {
        const ini = new Date(inicio.getTime() + i * 7 * umDiaMs);
        ini.setHours(0, 0, 0, 0);
        const fimS = new Date(ini.getTime() + 7 * umDiaMs);
        buckets.push({ inicio: ini, fim: fimS, label: ini.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), acertos: 0, erros: 0 });
    }
    return buckets;
}

// Barras + linha: questões resolvidas e % de acerto ao longo do período
// escolhido no filtro de data — pra acompanhar a evolução do desempenho
// (independe do plano/edital).
function renderizarGraficoEstatEvolucao() {
    const canvas = document.getElementById('chart-estat-evolucao');
    if (!canvas || typeof Chart === 'undefined') return;
    destruirGraficoEstatistica('evolucao');

    const subEl = document.getElementById('estat-evolucao-sub');
    if (subEl) subEl.textContent = textoPeriodoFiltroEstatisticas();

    const { inicio, fim } = obterIntervaloFiltroEstatisticas();
    const buckets = gerarBucketsEvolucaoEstatisticas(inicio, fim);

    sessoesEstatisticasCache.forEach(s => {
        const dataFim = new Date(s.fim);
        if (dataFim < inicio || dataFim > fim) return;
        const bucket = buckets.find(b => dataFim >= b.inicio && dataFim < b.fim);
        if (!bucket) return;
        bucket.acertos += s.acertos || 0;
        bucket.erros += s.erros || 0;
    });

    const corTexto = corCssVar('--text-muted', '#64748b');
    const corGrade = corCssVar('--border', '#e2e8f0');
    const corPrimaria = corCssVar('--primary', '#2563eb');

    graficosEstatisticas.evolucao = new Chart(canvas, {
        data: {
            labels: buckets.map(b => b.label),
            datasets: [
                {
                    type: 'bar',
                    label: 'Questões resolvidas',
                    data: buckets.map(b => b.acertos + b.erros),
                    backgroundColor: corPrimaria,
                    borderRadius: 3,
                    yAxisID: 'y'
                },
                {
                    type: 'line',
                    label: '% de acerto',
                    data: buckets.map(b => {
                        const total = b.acertos + b.erros;
                        return total > 0 ? Math.round((b.acertos / total) * 100) : null;
                    }),
                    borderColor: '#f59e0b',
                    backgroundColor: '#f59e0b',
                    yAxisID: 'y1',
                    tension: 0.3,
                    spanGaps: true
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'bottom', labels: { color: corTexto, boxWidth: 12, font: { size: 11 } } } },
            scales: {
                x: { ticks: { color: corTexto, font: { size: 10 } }, grid: { display: false } },
                y: { beginAtZero: true, position: 'left', ticks: { color: corTexto, precision: 0 }, grid: { color: corGrade } },
                y1: { beginAtZero: true, max: 100, position: 'right', ticks: { color: corTexto, callback: (v) => v + '%' }, grid: { display: false } }
            }
        }
    });
}

// ==================================================================
// VIEW: FLASHCARDS (baralhos próprios + importação do Anki + revisão
// com repetição espaçada, no estilo SM-2/Anki). Baralhos são
// independentes dos planos de estudo (Edital) — só pertencem ao usuário.
// ==================================================================

let baralhosCache = [];
let baralhoAtualId = null; // baralho aberto na tela de detalhe
let cartoesDoBaralhoCache = [];
let baralhoEmEdicaoId = null; // null = criando um baralho novo no modal

// Pastas expandidas na árvore de baralhos (visão "Geral", que reproduz a
// estrutura de pastas do Anki) — guarda o caminho completo (ex:
// "ENAM::Direito Administrativo") de cada pasta aberta. Não persiste.
let flashcardsPastasExpandidas = new Set();

let filaRevisaoCache = []; // cartões ainda não vistos nesta sessão, na ordem original (mais atrasado primeiro)
// Cartões já respondidos nesta sessão que voltaram pro passo de aprendizado
// (minutos) e estão aguardando a própria vez — mantida SEPARADA da fila
// original e ordenada por horário, pra poder intercalar: assim que o
// horário de um deles vence, ele entra na frente do próximo cartão "novo"
// da fila original, em vez de só reaparecer depois que ela acabar (ver
// mostrarProximoCartaoRevisao()).
let filaAprendizadoCache = [];
let cartaoRevisaoAtual = null;
let respostaRevisaoRevelada = false;
// Timer usado quando não sobra cartão "novo" pra mostrar e o próximo de
// aprendizado ainda não "venceu" — ver mostrarProximoCartaoRevisao().
let timeoutProximoCartaoRevisao = null;

let cartaoEmEdicaoId = null; // null = criando um cartão novo no modal

// Remove tags HTML de um texto (usado só pra montar prévias curtas nas
// listas — o conteúdo completo, com formatação/imagens, é mostrado sem
// alterações na tela de revisão).
function removerTagsHtmlFlashcard(html) {
    return (html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

async function carregarFlashcards() {
    mostrarTelaFlashcards('lista');
    try {
        const res = await fetch('/api/flashcards/baralhos');
        baralhosCache = await res.json();
    } catch (err) {
        console.error('Erro ao carregar baralhos:', err);
        baralhosCache = [];
    }
    renderizarFiltroFlashcards();
    renderizarBaralhos();
}

// Nome do "baralho inteiro" (nível raiz) de cada baralho salvo — pra quem
// veio de importação do Anki, é o primeiro segmento do caminho (ex: "ENAM",
// ignorando matéria/tópico/subtópico); pra baralho avulso (sem pastas),
// é a própria matéria informada na criação. Cada raiz vira 1 pílula.
function raizDoBaralho(b) {
    if ((b.caminho || []).length > 0) return b.caminho[0];
    // Baralho avulso (sem "::" no nome) é raiz dele mesmo — igual a um
    // deck de primeiro nível no Anki — e ganha sua própria pílula.
    return (b.materia || '').trim() || b.nome;
}

// Monta as pílulas "🌐 Geral" + cada baralho inteiro (raiz) existente no
// cabeçalho da aba Flashcards — clicar em "Geral" mostra tudo; clicar numa
// pílula mostra só aquele baralho (com todas as suas matérias/tópicos por
// dentro), nunca um tópico solto no menu de cima.
function renderizarFiltroFlashcards() {
    const row = document.getElementById('flashcards-escopo-row');
    if (!row) return;

    const raizes = [...new Set(baralhosCache.map(raizDoBaralho).filter(r => r !== ''))]
        .sort((a, b) => a.localeCompare(b, 'pt-BR'));

    // Se a raiz escolhida no filtro não existe mais em nenhum baralho, volta pra Geral.
    if (flashcardsFiltroMateria !== 'geral' && !raizes.includes(flashcardsFiltroMateria)) {
        flashcardsFiltroMateria = 'geral';
        localStorage.setItem('flashcards_filtro_materia', flashcardsFiltroMateria);
    }

    row.innerHTML = '';
    const btnGeral = document.createElement('button');
    btnGeral.type = 'button';
    btnGeral.className = 'escopo-pill' + (flashcardsFiltroMateria === 'geral' ? ' ativo' : '');
    btnGeral.innerHTML = '<span class="escopo-pill-icone">🌐</span> Geral';
    btnGeral.onclick = () => definirFiltroFlashcards('geral');
    row.appendChild(btnGeral);

    raizes.forEach(raiz => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'escopo-pill' + (flashcardsFiltroMateria === raiz ? ' ativo' : '');
        btn.innerHTML = '<span class="escopo-pill-icone">📘</span> ' + raiz;
        btn.onclick = () => definirFiltroFlashcards(raiz);
        row.appendChild(btn);
    });

    const nomeEl = document.getElementById('cabecalho-flashcards-filtro-nome');
    if (nomeEl) nomeEl.textContent = flashcardsFiltroMateria === 'geral' ? 'Geral' : flashcardsFiltroMateria;
}

function definirFiltroFlashcards(materia) {
    flashcardsFiltroMateria = materia;
    localStorage.setItem('flashcards_filtro_materia', flashcardsFiltroMateria);
    renderizarFiltroFlashcards();
    renderizarBaralhos();
}

function mostrarTelaFlashcards(tela) {
    const blocoLista = document.getElementById('flashcards-lista-bloco');
    const blocoDetalhe = document.getElementById('flashcards-detalhe-bloco');
    const blocoRevisar = document.getElementById('flashcards-revisar-bloco');
    if (blocoLista) blocoLista.style.display = tela === 'lista' ? 'block' : 'none';
    if (blocoDetalhe) blocoDetalhe.style.display = tela === 'detalhe' ? 'block' : 'none';
    if (blocoRevisar) blocoRevisar.style.display = tela === 'revisar' ? 'block' : 'none';
}

// --- ÁRVORE DE BARALHOS (visão "Geral") ---
// Reproduz o navegador de baralhos do Anki: pastas (matéria/subpasta, vindas
// do "caminho" de cada baralho importado) expansíveis, com Novo/Aprender/
// Revisar somados por pasta, e os baralhos-folha com seus próprios números.

// Cada NÓ da árvore mora numa posição de caminho completo (matéria/tópico/
// subtópico/nome) e pode, ao mesmo tempo, ter cartões PRÓPRIOS (nodo.baralho
// preenchido) e ter filhos (subbaralhos dentro dele) — exatamente como um
// deck no Anki, que pode ter cartas e subdecks ao mesmo tempo. Não existe
// mais uma separação rígida entre "pasta" e "baralho-folha": um baralho que
// já tem cartões vira automaticamente um "baralho-pai" assim que alguém cria
// outro baralho com o caminho dele como prefixo — sem precisar converter nada.
function construirArvoreBaralhos(baralhos) {
    const raiz = { nome: null, filhos: new Map(), baralho: null };
    baralhos.forEach(b => {
        const caminhoCompleto = [...(b.caminho || []), b.nome];
        let nodo = raiz;
        caminhoCompleto.forEach(segmento => {
            if (!nodo.filhos.has(segmento)) nodo.filhos.set(segmento, { nome: segmento, filhos: new Map(), baralho: null });
            nodo = nodo.filhos.get(segmento);
        });
        nodo.baralho = b;
    });
    return raiz;
}

function agregarContagensArvore(nodo) {
    let novos = 0, aprender = 0, revisar = 0;
    if (nodo.baralho) {
        novos += nodo.baralho.novos || 0;
        aprender += nodo.baralho.aprender || 0;
        revisar += nodo.baralho.revisar || 0;
    }
    nodo.filhos.forEach(filho => {
        const sub = agregarContagensArvore(filho);
        novos += sub.novos; aprender += sub.aprender; revisar += sub.revisar;
    });
    return { novos, aprender, revisar };
}

function renderizarContagensArvore(cont) {
    return `
        <span class="baralho-arvore-contagens">
            <span class="contagem-novo" title="Novos">${cont.novos || 0}</span>
            <span class="contagem-aprender" title="Aprendendo">${cont.aprender || 0}</span>
            <span class="contagem-revisar" title="Pra revisar">${cont.revisar || 0}</span>
        </span>
    `;
}

function renderizarNodoArvoreBaralhos(nodo, caminhoAtual, profundidade) {
    let html = '';

    const filhosOrdenados = [...nodo.filhos.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    filhosOrdenados.forEach(filho => {
        const caminhoFilho = [...caminhoAtual, filho.nome];
        const chave = caminhoFilho.join('::');
        const chaveEscapada = chave.replace(/'/g, "\\'");
        const nomeEscapado = filho.nome.replace(/"/g, '&quot;');
        const temFilhos = filho.filhos.size > 0;
        const expandido = temFilhos && flashcardsPastasExpandidas.has(chave);
        const cont = agregarContagensArvore(filho);
        const temPendente = cont.revisar > 0 || cont.novos > 0 || cont.aprender > 0;
        const b = filho.baralho; // preenchido quando esse nó também é um baralho com cartões próprios

        // Um baralho SEM nenhum cartão que só está servindo de pasta (tem
        // subbaralhos dentro) é tratado visualmente como uma pasta pura —
        // sem o ícone de baralho, badge do Anki, nome clicável ou lixeira —
        // exatamente como "Direito Administrativo" etc. no ENAM, que nunca
        // chegaram a virar um documento próprio. Isso evita que criar
        // subbaralhos por "+" (que agora sempre cria um documento vazio nesse
        // nível) deixe a árvore cheia de "baralhos" que na prática são só
        // organização, sem cartão nenhum.
        const ehBaralhoDeVerdade = b && (!temFilhos || (b.totalCartoes || 0) > 0);

        html += `
            <div class="baralho-arvore-pasta">
                <div class="baralho-arvore-pasta-header" style="--profundidade:${profundidade}" onclick="${temFilhos ? `toggleFlashcardsPasta('${chaveEscapada}')` : (ehBaralhoDeVerdade ? `abrirBaralho('${b._id}')` : '')}">
                    <span class="seta-subtopicos">${temFilhos ? (expandido ? '▾' : '▸') : ''}</span>
                    <span class="baralho-arvore-pasta-nome" ${ehBaralhoDeVerdade && temFilhos ? `onclick="event.stopPropagation(); abrirBaralho('${b._id}')" title="Ver cartões"` : ''}>
                        ${ehBaralhoDeVerdade ? '📘 ' : ''}${filho.nome}${ehBaralhoDeVerdade && b.origem === 'anki' ? ' <span class="baralho-card-origem-anki">Anki</span>' : ''}
                    </span>
                    <span class="baralho-arvore-quebra"></span>
                    ${renderizarContagensArvore(cont)}
                    <span class="baralho-arvore-acoes">
                        ${temPendente
                            ? `<button type="button" class="baralho-arvore-revisar-pasta" onclick="event.stopPropagation(); revisarPasta('${chaveEscapada}')" title="Revisar tudo em &quot;${nomeEscapado}&quot;">▶</button>`
                            : ''}
                        <button type="button" class="baralho-arvore-exportar" onclick="event.stopPropagation(); exportarPasta('${chaveEscapada}')" title="Exportar &quot;${nomeEscapado}&quot; (arquivo .json)">⬇</button>
                        <button type="button" class="baralho-arvore-add-sub" onclick="event.stopPropagation(); abrirModalNovoBaralho('${chaveEscapada}')" title="Novo baralho dentro de &quot;${nomeEscapado}&quot;">+</button>
                        <button type="button" class="baralho-arvore-excluir" onclick="event.stopPropagation(); excluirPasta('${chaveEscapada}')" title="Excluir &quot;${nomeEscapado}&quot; e tudo que está dentro">🗑️</button>
                    </span>
                </div>
                ${expandido ? renderizarNodoArvoreBaralhos(filho, caminhoFilho, profundidade + 1) : ''}
            </div>
        `;
    });

    return html;
}

function toggleFlashcardsPasta(chave) {
    if (flashcardsPastasExpandidas.has(chave)) flashcardsPastasExpandidas.delete(chave);
    else flashcardsPastasExpandidas.add(chave);
    renderizarBaralhos();
}

// Baralhos que ficam dentro (ou exatamente na raiz) de um nó da árvore —
// tanto os cartões do próprio baralho daquele nó (se ele tiver) quanto os
// de todo subbaralho aninhado nele.
function baralhosDaPasta(chave) {
    const segmentos = chave.split('::');
    return baralhosCache.filter(b => {
        const caminhoCompleto = [...(b.caminho || []), b.nome];
        if (caminhoCompleto.length < segmentos.length) return false;
        return segmentos.every((seg, i) => caminhoCompleto[i] === seg);
    });
}

// "▶" no cabeçalho de um nó — revisa TODOS os cartões pendentes daquele nó
// (incluindo os dele mesmo, se for um baralho-pai) e de tudo que está
// aninhado dentro, de uma vez só.
function revisarPasta(chave) {
    const ids = baralhosDaPasta(chave).map(b => b._id);
    if (ids.length === 0) return;
    iniciarRevisao(ids);
}

function renderizarBaralhos() {
    const grid = document.getElementById('flashcards-baralhos-grid');
    const vazio = document.getElementById('flashcards-vazio');
    if (!grid) return;

    if (baralhosCache.length === 0) {
        if (vazio) {
            vazio.style.display = 'block';
            vazio.textContent = 'Você ainda não tem nenhum baralho. Crie um do zero ou importe um baralho do Anki (.apkg) pra começar!';
        }
        grid.innerHTML = '';
        grid.classList.remove('modo-arvore');
        return;
    }

    // "Geral" mostra a árvore inteira; qualquer outra pílula é sempre um
    // baralho INTEIRO (raiz) — mostra a mesma árvore, só que filtrada pra
    // conter apenas esse baralho (com todas as matérias/tópicos por dentro),
    // nunca uma lista solta de tópicos.
    const baralhosNoEscopo = flashcardsFiltroMateria === 'geral'
        ? baralhosCache
        : baralhosCache.filter(b => raizDoBaralho(b) === flashcardsFiltroMateria);

    if (vazio) {
        vazio.style.display = baralhosNoEscopo.length === 0 ? 'block' : 'none';
        vazio.textContent = flashcardsFiltroMateria === 'geral'
            ? 'Você ainda não tem nenhum baralho. Crie um do zero ou importe um baralho do Anki (.apkg) pra começar!'
            : `Nenhum cartão em "${flashcardsFiltroMateria}" ainda.`;
    }

    grid.classList.add('modo-arvore');
    const arvore = construirArvoreBaralhos(baralhosNoEscopo);
    grid.innerHTML = `
        <div class="baralho-arvore-cabecalho">
            <span class="baralho-arvore-cabecalho-nome">Baralho</span>
            <span class="baralho-arvore-quebra"></span>
            <span class="baralho-arvore-contagens">
                <span class="contagem-novo" title="Novos" data-curto="Nv">Novo</span>
                <span class="contagem-aprender" title="Aprendendo" data-curto="Apr">Aprender</span>
                <span class="contagem-revisar" title="Pra revisar" data-curto="Rev">Revisar</span>
            </span>
            <span class="baralho-arvore-acoes"></span>
        </div>
        <div class="baralho-arvore">${renderizarNodoArvoreBaralhos(arvore, [], 0)}</div>
    `;
}

// --- MODAL: CRIAR/EDITAR BARALHO ---
// O campo "Nome do baralho" aceita caminho com "::" igual ao Anki — o
// último pedaço é o nome do baralho em si, e os anteriores são as pastas
// (matéria/tópico/subtópico) onde ele vai morar na árvore.

// Separador visual usado só no campo "Pasta" do modal — bem mais amigável
// que pedir pra pessoa digitar "::" toda vez (o "::" continua existindo só
// como identificador interno da árvore, nunca aparece pra quem usa o app).
const SEPARADOR_PASTA_EXIBICAO = ' › ';

// Lê o campo "Pasta" (aceita o separador bonito " › ", mas também aceita
// "/" ou ">" soltos, pra ser tolerante com quem digitar diferente) e devolve
// o array de segmentos do caminho.
function lerCaminhoDoCampoPasta(texto) {
    return texto.split(/\s*[›/>]\s*|::/).map(s => s.trim()).filter(s => s !== '');
}

// Todas as pastas já existentes (cada prefixo do caminho de cada baralho),
// pra alimentar o autocomplete do campo "Pasta" — assim a pessoa escolhe
// entre as que já existem em vez de ter que lembrar/digitar tudo de novo.
function todasAsPastasConhecidas() {
    const caminhos = new Set();
    baralhosCache.forEach(b => {
        const completo = [...(b.caminho || []), b.nome];
        // Cada prefixo do caminho completo é uma pasta navegável (o próprio
        // baralho incluso, já que ele pode virar pai de outros a qualquer momento).
        for (let i = 1; i <= completo.length; i++) {
            caminhos.add(completo.slice(0, i).join(SEPARADOR_PASTA_EXIBICAO));
        }
    });
    return [...caminhos].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

function atualizarDatalistPastas() {
    const datalist = document.getElementById('baralho-pastas-datalist');
    if (!datalist) return;
    datalist.innerHTML = todasAsPastasConhecidas().map(p => `<option value="${p.replace(/"/g, '&quot;')}"></option>`).join('');
}

// Chamada tanto pelo botão geral "+ Novo baralho" (sem prefixo, ou com o
// baralho raiz atualmente selecionado no filtro) quanto pelo botão "+" de
// cada nó da árvore (com o caminho daquele nó já pré-preenchido no campo
// "Pasta", pra só faltar digitar o nome do novo subbaralho).
function abrirModalNovoBaralho(prefixoCaminho) {
    baralhoEmEdicaoId = null;
    document.getElementById('modal-baralho-titulo').textContent = 'Novo baralho';
    atualizarDatalistPastas();
    const prefixo = prefixoCaminho || (flashcardsFiltroMateria !== 'geral' ? flashcardsFiltroMateria : '');
    document.getElementById('baralho-pasta-input').value = prefixo ? prefixo.split('::').join(SEPARADOR_PASTA_EXIBICAO) : '';
    document.getElementById('baralho-nome-input').value = '';
    document.getElementById('modal-baralho-overlay').style.display = 'flex';
    document.getElementById('baralho-nome-input').focus();
}

function abrirModalEditarBaralho() {
    const baralho = baralhosCache.find(b => b._id === baralhoAtualId);
    if (!baralho) return;
    baralhoEmEdicaoId = baralhoAtualId;
    document.getElementById('modal-baralho-titulo').textContent = 'Editar baralho';
    atualizarDatalistPastas();
    document.getElementById('baralho-pasta-input').value = (baralho.caminho || []).join(SEPARADOR_PASTA_EXIBICAO);
    document.getElementById('baralho-nome-input').value = baralho.nome;
    document.getElementById('modal-baralho-overlay').style.display = 'flex';
}

function fecharModalBaralho() {
    document.getElementById('modal-baralho-overlay').style.display = 'none';
}

async function salvarBaralho() {
    const caminho = lerCaminhoDoCampoPasta(document.getElementById('baralho-pasta-input').value.trim());
    const nome = document.getElementById('baralho-nome-input').value.trim();
    if (!nome) return;

    try {
        let resultado;
        if (baralhoEmEdicaoId) {
            const res = await fetch(`/api/flashcards/baralhos/${baralhoEmEdicaoId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nome, caminho })
            });
            resultado = await res.json();
            const detalheNome = document.getElementById('flashcards-detalhe-nome');
            if (detalheNome && baralhoAtualId === baralhoEmEdicaoId) detalheNome.textContent = nome;
        } else {
            const res = await fetch('/api/flashcards/baralhos', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nome, caminho })
            });
            resultado = await res.json();
        }
        fecharModalBaralho();
        await carregarFlashcards();

        // Quando o baralho criado/editado fica dentro de outro que já tinha
        // cartões direto nele, o servidor move esses cartões automaticamente
        // pra um subbaralho "Geral" — avisa aqui pra não parecer mágica.
        if (resultado && resultado.migracao) {
            const m = resultado.migracao;
            alert(`"${m.nomeAntigo}" tinha ${m.totalCartoes} cartão(ões) direto nele. Pra abrir espaço pro(s) subbaralho(s), eles foram movidos automaticamente pra um novo subbaralho chamado "${m.novoNome}", dentro de "${m.nomeAntigo}". Você pode renomear esse subbaralho quando quiser.`);
        }
    } catch (err) {
        console.error('Erro ao salvar baralho:', err);
    }
}

async function excluirBaralho(id) {
    if (!confirm('Excluir esse baralho e todos os seus cartões? Essa ação não pode ser desfeita.')) return;
    try {
        await fetch(`/api/flashcards/baralhos/${id}`, { method: 'DELETE' });
        await carregarFlashcards();
    } catch (err) {
        console.error('Erro ao excluir baralho:', err);
    }
}

// Exclui uma pasta/baralho da árvore com tudo que há dentro (subbaralhos e cartões).
async function excluirPasta(chave) {
    const nome = chave.split('::').pop();
    const baralhos = baralhosDaPasta(chave);
    const totalCartoes = baralhos.reduce((t, b) => t + (b.totalCartoes || 0), 0);
    const resumo = baralhos.length > 1
        ? `${baralhos.length} baralhos e ${totalCartoes} cartões`
        : `${totalCartoes} cartão(ões)`;
    if (!confirm(`Excluir "${nome}" e TUDO que está dentro (${resumo})?\n\nEssa ação não pode ser desfeita. Se quiser guardar uma cópia, exporte antes (botão ⬇).`)) return;
    try {
        const res = await fetch(`/api/flashcards/pasta?caminho=${encodeURIComponent(chave)}`, { method: 'DELETE' });
        const d = await res.json();
        if (!d.success) throw new Error(d.error || 'Falha');
        flashcardsPastasExpandidas.delete(chave);
        await carregarFlashcards();
    } catch (err) {
        console.error('Erro ao excluir pasta:', err);
        alert('Não foi possível excluir agora.');
    }
}

// --- MODAL: IMPORTAR DO ANKI ---

function abrirModalImportarAnki() {
    document.getElementById('importar-anki-nome-input').value = '';
    document.getElementById('importar-anki-arquivo-input').value = '';
    document.getElementById('importar-anki-arquivo-nome').textContent = 'Nenhum arquivo selecionado';
    document.getElementById('modal-importar-anki-overlay').style.display = 'flex';
}

function fecharModalImportarAnki() {
    document.getElementById('modal-importar-anki-overlay').style.display = 'none';
}

function atualizarNomeArquivoAnki(event) {
    const arquivo = event.target.files && event.target.files[0];
    document.getElementById('importar-anki-arquivo-nome').textContent = arquivo ? arquivo.name : 'Nenhum arquivo selecionado';
}

async function confirmarImportarAnki() {
    const input = document.getElementById('importar-anki-arquivo-input');
    const arquivo = input.files && input.files[0];
    if (!arquivo) { alert('Escolha um arquivo .apkg pra importar.'); return; }

    const nome = document.getElementById('importar-anki-nome-input').value.trim();
    const btn = document.getElementById('btn-confirmar-importar-anki');
    const textoOriginal = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Importando...';

    try {
        const formData = new FormData();
        formData.append('arquivo', arquivo);
        if (nome) formData.append('nome', nome);

        const res = await fetch('/api/flashcards/baralhos/importar-anki', { method: 'POST', body: formData });
        const dados = await res.json();
        if (!dados.success) {
            alert(dados.error || 'Não foi possível importar esse baralho.');
            return;
        }
        fecharModalImportarAnki();
        flashcardsFiltroMateria = 'geral';
        localStorage.setItem('flashcards_filtro_materia', 'geral');
        await carregarFlashcards();
        const rotuloBaralhos = dados.totalBaralhos === 1 ? '1 baralho' : `${dados.totalBaralhos} baralhos`;
        alert(`Importação concluída! ${rotuloBaralhos}, ${dados.totalImportado} cartões — mantendo a estrutura de pastas do Anki (veja em "🌐 Geral").`);
    } catch (err) {
        console.error('Erro ao importar baralho do Anki:', err);
        alert('Não foi possível importar esse baralho.');
    } finally {
        btn.disabled = false;
        btn.textContent = textoOriginal;
    }
}

// --- DETALHE DO BARALHO (lista de cartões) ---

async function abrirBaralho(id) {
    baralhoAtualId = id;
    const baralho = baralhosCache.find(b => b._id === id);
    document.getElementById('flashcards-detalhe-nome').textContent = baralho ? baralho.nome : 'Baralho';

    // Troca de baralho encerra qualquer seleção em massa que tenha ficado
    // pendente (evita "selecionado(s)" fantasma vindo de outro baralho).
    if (modoSelecaoCartoes || cartoesSelecionados.size > 0) {
        modoSelecaoCartoes = false;
        cartoesSelecionados.clear();
        atualizarBarraSelecaoCartoes();
    }

    mostrarTelaFlashcards('detalhe');
    try {
        const res = await fetch(`/api/flashcards/baralhos/${id}/cards`);
        cartoesDoBaralhoCache = await res.json();
    } catch (err) {
        console.error('Erro ao carregar cartões:', err);
        cartoesDoBaralhoCache = [];
    }
    renderizarCartoesDoBaralho();
}

function voltarListaBaralhos() {
    baralhoAtualId = null;
    carregarFlashcards();
}

function renderizarCartoesDoBaralho() {
    const lista = document.getElementById('flashcards-cartoes-lista');
    const vazio = document.getElementById('flashcards-cartoes-vazio');
    if (!lista) return;

    if (vazio) vazio.style.display = cartoesDoBaralhoCache.length === 0 ? 'block' : 'none';

    lista.innerHTML = cartoesDoBaralhoCache.map(c => `
        <div class="cartao-item ${modoSelecaoCartoes && cartoesSelecionados.has(c._id) ? 'selecionado' : ''}"
            ${modoSelecaoCartoes ? `onclick="toggleSelecaoCartao('${c._id}', !cartoesSelecionados.has('${c._id}'))"` : ''}>
            ${modoSelecaoCartoes ? `
                <input type="checkbox" class="checkbox-selecao-item" ${cartoesSelecionados.has(c._id) ? 'checked' : ''}
                    onclick="event.stopPropagation()" onchange="toggleSelecaoCartao('${c._id}', this.checked)">
            ` : ''}
            <div class="cartao-item-conteudo">
                ${c.tipo === 'cloze' ? `<span class="cartao-item-tipo-badge">🕳️ Omissão${c.clozeIndice ? ` c${c.clozeIndice}` : ''}</span>` : ''}
                ${c.tipo === 'vf' ? `<span class="cartao-item-tipo-badge">✅❌ Verdadeiro/Falso</span>` : ''}
                <div class="cartao-item-frente">${removerTagsHtmlFlashcard(c.frente)}</div>
                <div class="cartao-item-verso">${c.tipo === 'vf' ? `Resposta: ${c.respostaVF ? 'Verdadeiro ✅' : 'Falso ❌'}` : removerTagsHtmlFlashcard(c.verso)}</div>
            </div>
            ${modoSelecaoCartoes ? '' : `
                <div class="cartao-item-acoes">
                    <button type="button" onclick="abrirModalEditarCartao('${c._id}')" title="Editar">✏️</button>
                    <button type="button" onclick="abrirModalMoverCartao('${c._id}')" title="Mover ou copiar pra outro baralho">↗️</button>
                    <button type="button" onclick="excluirCartao('${c._id}')" title="Excluir">🗑️</button>
                </div>
            `}
        </div>
    `).join('');
}

// --- EDITOR RICO (usado nos campos de frente/verso/texto com omissão) ---
// Os campos são <div contenteditable>, não <textarea>, pra permitir negrito/
// itálico/etc — o "conteúdo" deles é o próprio innerHTML.

// Guarda a última seleção de texto feita DENTRO de um campo editável, porque
// clicar num botão da barra de formatação tira o foco do campo (perderíamos
// a seleção se não guardássemos antes).
let ultimoRangeEditor = null;
let ultimoEditorFocadoId = null;

function salvarSelecaoEditor(event) {
    const el = event.currentTarget;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        ultimoRangeEditor = sel.getRangeAt(0).cloneRange();
        ultimoEditorFocadoId = el.id;
    }
}

// No celular, selecionar mais de uma palavra normalmente é: toca numa
// palavra (seleciona só ela) e depois ARRASTA as alcinhas azuis pra
// estender a seleção pras palavras ao lado. Esse arrastar não dispara
// mouseup/keyup/focus no campo (os eventos que o salvarSelecaoEditor acima
// escuta) — então a seleção "guardada" ficava travada só na primeira
// palavra tocada, e o "Omitir" acabava escondendo só ela, mesmo a pessoa
// vendo a frase inteira destacada na tela. O evento "selectionchange" do
// próprio documento, por outro lado, dispara continuamente enquanto a
// seleção muda (incluindo esse arrastar de alcinha) — então usamos ele
// pra manter a seleção sempre atualizada de verdade, em vez de confiar só
// nos eventos de mouse/teclado.
document.addEventListener('selectionchange', () => {
    const el = document.activeElement;
    if (!el || !el.classList || !el.classList.contains('editor-campo')) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        ultimoRangeEditor = sel.getRangeAt(0).cloneRange();
        ultimoEditorFocadoId = el.id;
    }
});

function restaurarSelecaoEditor() {
    if (!ultimoRangeEditor || !ultimoEditorFocadoId) return null;
    const el = document.getElementById(ultimoEditorFocadoId);
    if (!el) return null;
    el.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(ultimoRangeEditor);
    return el;
}

function aplicarFormatoTexto(comando, valor) {
    restaurarSelecaoEditor();
    document.execCommand(comando, false, valor || null);
}

// Insere um caractere (ex: "°") no ponto onde o cursor estava no campo,
// sem precisar copiar/colar ou trocar de teclado.
function inserirCaractereEditor(caractere) {
    restaurarSelecaoEditor();
    document.execCommand('insertText', false, caractere);
}

// Listas com numeração/letras/traços. "numerada" e "marcadores" usam a
// lista padrão do navegador (1. 2. 3. / •); "letras" reaproveita a lista
// numerada só trocando o estilo do marcador pra "a) b) c)" via CSS (ver
// ".lista-letras" no style.css) — o document.execCommand não tem um modo
// de lista com letras pronto.
function aplicarListaEditor(tipo) {
    const el = restaurarSelecaoEditor();
    if (!el) return;
    document.execCommand(tipo === 'marcadores' ? 'insertUnorderedList' : 'insertOrderedList', false, null);

    if (tipo === 'letras' || tipo === 'marcadores') {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            const noh = sel.getRangeAt(0).startContainer;
            const elemento = noh.nodeType === 3 ? noh.parentElement : noh;
            const lista = elemento ? elemento.closest(tipo === 'letras' ? 'ol' : 'ul') : null;
            if (lista) lista.classList.add(tipo === 'letras' ? 'lista-letras' : 'lista-tracos');
        }
    }
}

// --- CORES FAVORITAS (texto e realce) ---
// Em vez do seletor de cor "cru" do navegador toda vez, a pessoa tem uma
// paleta de cores favoritas (6 de cada tipo) já prontas pra clicar — e pode
// trocar/adicionar uma nova a qualquer momento pelo "+", que abre o seletor
// nativo só pra ESCOLHER a cor nova; ela entra na paleta (na frente) e, se
// já tiver 6 salvas, a mais antiga sai — ou seja, pode ir substituindo as
// que já existem com o tempo, sem precisar de tela de configuração à parte.
const CORES_FAVORITAS_KEY = { texto: 'checkestudos_cores_favoritas_texto', realce: 'checkestudos_cores_favoritas_realce' };
const CORES_FAVORITAS_PADRAO = {
    texto: ['#1e293b', '#dc2626', '#2563eb', '#16a34a', '#d97706', '#7c3aed'],
    realce: ['#fff59d', '#bbf7d0', '#bfdbfe', '#fecdd3', '#fed7aa', '#e9d5ff']
};
const CORES_FAVORITAS_MAX = 6;

function obterCoresFavoritas(tipo) {
    try {
        const salvo = JSON.parse(localStorage.getItem(CORES_FAVORITAS_KEY[tipo]));
        if (Array.isArray(salvo) && salvo.length > 0) return salvo.slice(0, CORES_FAVORITAS_MAX);
    } catch (err) { /* usa o padrão */ }
    return CORES_FAVORITAS_PADRAO[tipo].slice();
}

function salvarCoresFavoritas(tipo, lista) {
    try { localStorage.setItem(CORES_FAVORITAS_KEY[tipo], JSON.stringify(lista)); } catch (err) { /* segue sem salvar */ }
}

function adicionarCorFavorita(tipo, cor) {
    let lista = obterCoresFavoritas(tipo).filter(c => c.toLowerCase() !== cor.toLowerCase());
    lista.unshift(cor);
    if (lista.length > CORES_FAVORITAS_MAX) lista = lista.slice(0, CORES_FAVORITAS_MAX);
    salvarCoresFavoritas(tipo, lista);
}

function aplicarCorFavorita(tipo, cor) {
    restaurarSelecaoEditor();
    document.execCommand(tipo === 'realce' ? 'hiliteColor' : 'foreColor', false, cor);
}

// Guarda qual paleta (texto ou realce) pediu pra abrir o seletor nativo,
// já que o mesmo <input type="color"> oculto é reaproveitado pelas duas.
let corFavoritaTipoPendente = null;

function abrirSeletorNovaCorFavorita(tipo) {
    corFavoritaTipoPendente = tipo;
    const input = document.getElementById('cor-favorita-input-oculto');
    if (input) input.click();
}

function corFavoritaEscolhida(valor) {
    const tipo = corFavoritaTipoPendente;
    corFavoritaTipoPendente = null;
    if (!tipo) return;
    adicionarCorFavorita(tipo, valor);
    aplicarCorFavorita(tipo, valor);
    renderizarPaletasCores();
}

// Redesenha todas as paletas de cores favoritas presentes na tela agora
// (uma pra cada campo de texto, já que cada um tem sua própria barra de
// ferramentas) — chamado ao carregar a página e sempre que uma cor nova
// é adicionada, pra manter todas sincronizadas.
function renderizarPaletasCores() {
    document.querySelectorAll('.editor-toolbar-cores').forEach(container => {
        const tipo = container.dataset.corTipo === 'realce' ? 'realce' : 'texto';
        const titulo = tipo === 'realce' ? 'Realce' : 'Cor do texto';
        const cores = obterCoresFavoritas(tipo);
        container.innerHTML = cores.map(cor => `
            <button type="button" class="cor-favorita-swatch" style="background:${cor}" onmousedown="event.preventDefault()" onclick="aplicarCorFavorita('${tipo}', '${cor}')" title="${titulo}: ${cor}"></button>
        `).join('') + `
            <button type="button" class="cor-favorita-add" onmousedown="event.preventDefault()" onclick="abrirSeletorNovaCorFavorita('${tipo}')" title="Escolher uma cor nova e salvar como favorita">+</button>
        `;
    });
}

// "Desfazer" (tipo Ctrl+Z) pro campo de texto do cartão — no computador já
// dá pra usar o atalho do teclado, mas no celular/tablet não tem Ctrl+Z,
// então esse botão cobre esse caso. Foca de volta no campo que estava
// sendo editado antes de desfazer, senão o navegador desfaz no campo
// errado (ou em nenhum).
function desfazerEditor() {
    restaurarSelecaoEditor();
    document.execCommand('undo');
}

// Envolve o trecho selecionado num "cartão-mostrador" de omissão numerado
// (1, 2, 3...) — cada número novo vira um cartão diferente ao salvar, igual
// ao Anki (c1/c2/c3 no mesmo texto = cartões separados).
function proximoNumeroCloze(containerEl) {
    let max = 0;
    containerEl.querySelectorAll('.cloze-editor-marca').forEach(s => {
        const n = Number(s.dataset.cloze);
        if (n > max) max = n;
    });
    return max + 1;
}

// Número do "cartão ativo" — todo trecho marcado com "🕳️ Omitir" vira parte
// DESSE cartão (podendo ter vários trechos omitidos no mesmo cartão). Só
// muda quando a pessoa clica em "🕳️+ Novo cartão" ou mexe manualmente no
// contador acima do editor.
let clozeNumeroAtivo = 1;

function atualizarIndicadorClozeAtivo() {
    const el = document.getElementById('cloze-numero-ativo-valor');
    if (el) el.textContent = String(clozeNumeroAtivo);
}

function definirClozeNumeroAtivo(delta) {
    clozeNumeroAtivo = Math.max(1, clozeNumeroAtivo + delta);
    atualizarIndicadorClozeAtivo();
}

// Maior número cN encontrado num texto cloze salvo — usado ao reabrir um
// cartão pra edição, pra já deixar o "cartão ativo" no último número usado
// (ela pode então diminuir manualmente se quiser editar um cartão anterior).
function maiorNumeroClozeNoTexto(clozeTexto) {
    if (!clozeTexto) return 1;
    let max = 0;
    const regexNumerado = /\{\{c(\d+)::/g;
    let m;
    while ((m = regexNumerado.exec(clozeTexto)) !== null) {
        const n = Number(m[1]);
        if (n > max) max = n;
    }
    if (max === 0 && /\{\{[^{}:][^{}]*\}\}/.test(clozeTexto)) max = 1;
    return max > 0 ? max : 1;
}

// Envolve o trecho selecionado num "cartão-mostrador" de omissão com o
// número passado — usada tanto por "🕳️ Omitir" (mantém o cartão ativo)
// quanto por "🕳️+ Novo cartão" (usa um número novo).
function marcarSelecaoComoCloze(numero) {
    const editor = restaurarSelecaoEditor();
    if (!editor || editor.id !== 'cartao-cloze-input') {
        alert('Clique no campo de texto, selecione o trecho que quer esconder e tente de novo.');
        return;
    }
    const selecao = window.getSelection();
    if (!selecao || selecao.rangeCount === 0 || selecao.isCollapsed) {
        alert('Selecione o trecho do texto que você quer omitir, e clique em "🕳️ Omitir" de novo.');
        return;
    }
    const range = selecao.getRangeAt(0);
    const frag = range.cloneContents();
    const div = document.createElement('div');
    div.appendChild(frag);
    const conteudoHtml = div.innerHTML || div.textContent;

    range.deleteContents();
    const span = document.createElement('span');
    span.className = 'cloze-editor-marca';
    span.contentEditable = 'false';
    span.dataset.cloze = String(numero);
    span.title = 'Clique pra desomitir';
    span.setAttribute('onclick', 'desomitirMarca(this)');
    span.innerHTML = `${conteudoHtml}<sup class="cloze-editor-numero">${numero}</sup>`;
    range.insertNode(span);

    // Move o cursor pra depois do trecho recém-marcado.
    const novaSelecao = window.getSelection();
    const novoRange = document.createRange();
    novoRange.setStartAfter(span);
    novoRange.collapse(true);
    novaSelecao.removeAllRanges();
    novaSelecao.addRange(novoRange);
}

// "🕳️ Omitir" — continua omitindo no cartão ativo atual (não muda o número).
function omitirSelecao() {
    marcarSelecaoComoCloze(clozeNumeroAtivo);
}

// "🕳️+ Novo cartão" — o próximo trecho omitido vira um cartão SEPARADO.
function omitirSelecaoNovoCartao() {
    const editor = document.getElementById('cartao-cloze-input');
    clozeNumeroAtivo = proximoNumeroCloze(editor);
    atualizarIndicadorClozeAtivo();
    marcarSelecaoComoCloze(clozeNumeroAtivo);
}

// Clicar num trecho já omitido desfaz a omissão, devolvendo o texto puro
// (sem o "cartão-mostrador" nem o numerozinho sobrescrito).
function desomitirMarca(spanEl) {
    // Usa o innerHTML sem o <sup> pra preservar formatação (negrito/itálico
    // etc.) que porventura exista dentro do trecho omitido.
    const clone = spanEl.cloneNode(true);
    clone.querySelectorAll('.cloze-editor-numero').forEach(b => b.remove());
    const frag = document.createDocumentFragment();
    Array.from(clone.childNodes).forEach(n => frag.appendChild(n));
    spanEl.replaceWith(frag);
}

// Serializa o editor de omissão pro formato bruto {{cN::conteúdo}} guardado
// no banco (o mesmo formato que o Anki usa).
function converterEditorParaClozeTexto(editorEl) {
    const clone = editorEl.cloneNode(true);
    clone.querySelectorAll('.cloze-editor-numero').forEach(b => b.remove());
    let html = clone.innerHTML;
    html = html.replace(/<span class="cloze-editor-marca"[^>]*data-cloze="(\d+)"[^>]*>([\s\S]*?)<\/span>/g, (m, n, conteudo) => `{{c${n}::${conteudo}}}`);
    return html.trim();
}

// Reconstrói o HTML do editor a partir do texto bruto salvo (pra reabrir um
// cartão cloze existente pra edição, com as marcações visuais de volta).
function converterClozeTextoParaEditorHtml(clozeTexto) {
    if (!clozeTexto) return '';
    let html = clozeTexto.replace(/\{\{c(\d+)::([\s\S]*?)\}\}/g, (m, n, conteudo) => {
        const partes = conteudo.split('::');
        return `<span class="cloze-editor-marca" contenteditable="false" data-cloze="${n}" title="Clique pra desomitir" onclick="desomitirMarca(this)">${partes[0]}<sup class="cloze-editor-numero">${n}</sup></span>`;
    });
    // Formato antigo (sem número), de cartões criados antes desse editor.
    html = html.replace(/\{\{([^{}:][^{}]*)\}\}/g, (m, conteudo) => `<span class="cloze-editor-marca" contenteditable="false" data-cloze="1" title="Clique pra desomitir" onclick="desomitirMarca(this)">${conteudo}<sup class="cloze-editor-numero">1</sup></span>`);
    return html;
}

// --- MODAL: CRIAR/EDITAR CARTÃO ---

// Tipo de cartão selecionado no momento no modal: "basico" (frente/verso
// normais), "cloze" (texto único com trecho(s) omitidos, numerados) ou "vf"
// (afirmação + Verdadeiro/Falso).
let cartaoTipoAtual = 'basico';
// Resposta certa do cartão "vf" que está sendo criado/editado no momento
// (true = Verdadeiro, false = Falso) — separado do resto do "corpo" do
// cartão porque não vem de um campo de texto, e sim dos botões abaixo.
let cartaoVFRespostaCorreta = true;
// Quando o cartão está sendo editado a partir da tela de revisão (botão
// "✏️ Editar cartão"), salvar não deve sair da revisão — só atualizar a
// fila e continuar de onde estava.
let cartaoEdicaoEmRevisao = false;

function definirTipoCartao(tipo) {
    cartaoTipoAtual = tipo === 'cloze' ? 'cloze' : (tipo === 'vf' ? 'vf' : 'basico');
    document.getElementById('btn-tipo-basico').classList.toggle('ativo', cartaoTipoAtual === 'basico');
    document.getElementById('btn-tipo-cloze').classList.toggle('ativo', cartaoTipoAtual === 'cloze');
    document.getElementById('btn-tipo-vf').classList.toggle('ativo', cartaoTipoAtual === 'vf');
    document.getElementById('cartao-campos-basico').style.display = cartaoTipoAtual === 'basico' ? 'block' : 'none';
    document.getElementById('cartao-campos-cloze').style.display = cartaoTipoAtual === 'cloze' ? 'block' : 'none';
    document.getElementById('cartao-campos-vf').style.display = cartaoTipoAtual === 'vf' ? 'block' : 'none';
}

// Alterna qual das duas opções (Verdadeiro/Falso) é a resposta certa do
// cartão "vf" sendo criado/editado — só visual (classe "ativo" no botão
// escolhido); o valor de verdade fica em cartaoVFRespostaCorreta.
function definirRespostaVFCorreta(valor) {
    cartaoVFRespostaCorreta = valor === true;
    const btnV = document.getElementById('btn-vf-resposta-verdadeiro');
    const btnF = document.getElementById('btn-vf-resposta-falso');
    if (btnV) btnV.classList.toggle('ativo', cartaoVFRespostaCorreta === true);
    if (btnF) btnF.classList.toggle('ativo', cartaoVFRespostaCorreta === false);
}

function abrirModalNovoCartao() {
    cartaoEmEdicaoId = null;
    cartaoEdicaoEmRevisao = false;
    document.getElementById('modal-cartao-titulo').textContent = 'Novo cartão';
    document.getElementById('btn-excluir-cartao-modal').style.display = 'none';
    document.getElementById('cartao-frente-input').innerHTML = '';
    document.getElementById('cartao-verso-input').innerHTML = '';
    document.getElementById('cartao-cloze-input').innerHTML = '';
    document.getElementById('cartao-cloze-extra-input').innerHTML = '';
    document.getElementById('cartao-vf-frente-input').innerHTML = '';
    document.getElementById('cartao-vf-explicacao-input').innerHTML = '';
    definirRespostaVFCorreta(true);
    // Padrão agora é "Omissão (cloze)" em vez de "Básico" — é o tipo de
    // cartão mais usado, então já abre pronto pra digitar nesse modo.
    definirTipoCartao('cloze');
    clozeNumeroAtivo = 1;
    atualizarIndicadorClozeAtivo();
    document.getElementById('modal-cartao-overlay').style.display = 'flex';
}

function preencherModalCartaoComDados(cartao) {
    const ehCloze = cartao.tipo === 'cloze';
    const ehVF = cartao.tipo === 'vf';
    document.getElementById('modal-cartao-titulo').textContent = 'Editar cartão';
    document.getElementById('btn-excluir-cartao-modal').style.display = '';
    document.getElementById('cartao-frente-input').innerHTML = (!ehCloze && !ehVF) ? (cartao.frente || '') : '';
    document.getElementById('cartao-verso-input').innerHTML = (!ehCloze && !ehVF) ? (cartao.verso || '') : '';
    document.getElementById('cartao-cloze-input').innerHTML = ehCloze ? converterClozeTextoParaEditorHtml(cartao.clozeTexto) : '';
    document.getElementById('cartao-cloze-extra-input').innerHTML = ehCloze ? (cartao.clozeExtra || '') : '';
    document.getElementById('cartao-vf-frente-input').innerHTML = ehVF ? (cartao.frente || '') : '';
    document.getElementById('cartao-vf-explicacao-input').innerHTML = ehVF ? (cartao.verso || '') : '';
    definirRespostaVFCorreta(ehVF ? !!cartao.respostaVF : true);
    definirTipoCartao(ehCloze ? 'cloze' : (ehVF ? 'vf' : 'basico'));
    clozeNumeroAtivo = ehCloze ? maiorNumeroClozeNoTexto(cartao.clozeTexto) : 1;
    atualizarIndicadorClozeAtivo();
    document.getElementById('modal-cartao-overlay').style.display = 'flex';
}

function abrirModalEditarCartao(id) {
    const cartao = cartoesDoBaralhoCache.find(c => c._id === id);
    if (!cartao) return;
    cartaoEmEdicaoId = id;
    cartaoEdicaoEmRevisao = false;
    preencherModalCartaoComDados(cartao);
}

// Editar o cartão que está sendo revisado NA HORA, sem sair da tela de
// revisão — útil quando a pessoa percebe um erro ou quer ajustar algo no
// meio da sessão.
function editarCartaoDuranteRevisao() {
    if (!cartaoRevisaoAtual) return;
    cartaoEmEdicaoId = cartaoRevisaoAtual._id;
    cartaoEdicaoEmRevisao = true;
    preencherModalCartaoComDados(cartaoRevisaoAtual);
}

function fecharModalCartao() {
    document.getElementById('modal-cartao-overlay').style.display = 'none';
}

// Limpa só os campos de conteúdo do modal (mantendo o tipo escolhido —
// Básico ou Omissão — e o modal aberto), pra permitir cadastrar vários
// cartões seguidos sem precisar reabrir o modal a cada um.
function limparCamposModalCartaoParaProximo() {
    document.getElementById('cartao-frente-input').innerHTML = '';
    document.getElementById('cartao-verso-input').innerHTML = '';
    document.getElementById('cartao-cloze-input').innerHTML = '';
    document.getElementById('cartao-cloze-extra-input').innerHTML = '';
    document.getElementById('cartao-vf-frente-input').innerHTML = '';
    document.getElementById('cartao-vf-explicacao-input').innerHTML = '';
    definirRespostaVFCorreta(true);
    clozeNumeroAtivo = 1;
    atualizarIndicadorClozeAtivo();
    const idCampoFoco = cartaoTipoAtual === 'cloze' ? 'cartao-cloze-input' : (cartaoTipoAtual === 'vf' ? 'cartao-vf-frente-input' : 'cartao-frente-input');
    const campoFoco = document.getElementById(idCampoFoco);
    if (campoFoco) campoFoco.focus();
}

async function salvarCartao() {
    const corpo = { tipo: cartaoTipoAtual };

    if (cartaoTipoAtual === 'cloze') {
        const editor = document.getElementById('cartao-cloze-input');
        const clozeTexto = converterEditorParaClozeTexto(editor);
        if (!clozeTexto || !/\{\{c\d+::/.test(clozeTexto)) {
            alert('Selecione ao menos um trecho do texto e clique em "🕳️ Omitir" pra criar a lacuna.');
            return;
        }
        corpo.clozeTexto = clozeTexto;
        corpo.clozeExtra = document.getElementById('cartao-cloze-extra-input').innerHTML.trim();
    } else if (cartaoTipoAtual === 'vf') {
        const frente = document.getElementById('cartao-vf-frente-input').innerHTML.trim();
        const explicacao = document.getElementById('cartao-vf-explicacao-input').innerHTML.trim();
        if (!frente || frente === '<br>') {
            alert('Escreva a afirmação do cartão.');
            return;
        }
        corpo.frente = frente;
        corpo.verso = explicacao;
        corpo.respostaVF = cartaoVFRespostaCorreta === true;
    } else {
        const frente = document.getElementById('cartao-frente-input').innerHTML.trim();
        const verso = document.getElementById('cartao-verso-input').innerHTML.trim();
        if (!frente || frente === '<br>') return;
        corpo.frente = frente;
        corpo.verso = verso;
    }

    try {
        let res;
        if (cartaoEmEdicaoId) {
            res = await fetch(`/api/flashcards/cards/${cartaoEmEdicaoId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(corpo)
            });
        } else {
            res = await fetch(`/api/flashcards/baralhos/${baralhoAtualId}/cards`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(corpo)
            });
        }
        const dados = await res.json();
        if (!dados.success) {
            alert(dados.error || 'Não foi possível salvar esse cartão.');
            return;
        }

        if (cartaoEdicaoEmRevisao) {
            fecharModalCartao();
            cartaoEdicaoEmRevisao = false;
            // Atualiza a fila de revisão do zero (somando de novo todos os
            // baralhos da sessão, mesmo quando é uma revisão de pasta inteira)
            // — o cartão editado continua devido, então ele deve reaparecer,
            // e a sessão continua normal.
            const idsFila = revisaoIdsAtual.length > 0 ? revisaoIdsAtual : [baralhoAtualId];
            filaRevisaoCache = await buscarFilaRevisaoParaIds(idsFila);
            mostrarProximoCartaoRevisao();
        } else if (cartaoEmEdicaoId) {
            // Editando um cartão já existente (fora da revisão) — fecha
            // como sempre, não faz sentido continuar "adicionando" aqui.
            fecharModalCartao();
            await abrirBaralho(baralhoAtualId);
        } else {
            // Cartão novo: mantém o modal aberto pra continuar cadastrando
            // vários cartões em sequência — só limpa os campos e atualiza a
            // lista/contagens do baralho por trás, sem fechar.
            await abrirBaralho(baralhoAtualId);
            limparCamposModalCartaoParaProximo();
        }
    } catch (err) {
        console.error('Erro ao salvar cartão:', err);
    }
}

// Exclui o cartão que está aberto no modal de edição (da lista do baralho
// ou da revisão). Na revisão, tira o cartão das filas e segue pro próximo.
async function excluirCartaoDoModal() {
    const id = cartaoEmEdicaoId;
    if (!id) return;
    if (!confirm('Excluir esse cartão? Isso não pode ser desfeito.')) return;
    try {
        const res = await fetch(`/api/flashcards/cards/${id}`, { method: 'DELETE' });
        const dados = await res.json();
        if (!dados.success) {
            alert(dados.error || 'Não foi possível excluir esse cartão.');
            return;
        }
        fecharModalCartao();
        cartaoEmEdicaoId = null;
        if (cartaoEdicaoEmRevisao) {
            cartaoEdicaoEmRevisao = false;
            cartaoRevisaoAtual = null;
            filaRevisaoCache = filaRevisaoCache.filter(c => c._id !== id);
            filaAprendizadoCache = filaAprendizadoCache.filter(c => c._id !== id);
            historicoRevisao = historicoRevisao.filter(c => c._id !== id);
            mostrarProximoCartaoRevisao();
        } else {
            await abrirBaralho(baralhoAtualId);
        }
    } catch (err) {
        console.error('Erro ao excluir cartão:', err);
        alert('Não foi possível excluir esse cartão.');
    }
}

async function excluirCartao(id) {
    if (!confirm('Excluir esse cartão?')) return;
    try {
        await fetch(`/api/flashcards/cards/${id}`, { method: 'DELETE' });
        await abrirBaralho(baralhoAtualId);
    } catch (err) {
        console.error('Erro ao excluir cartão:', err);
    }
}

// --- SELEÇÃO EM MASSA DE CARTÕES (mover/copiar vários de uma vez) ---

let modoSelecaoCartoes = false;
let cartoesSelecionados = new Set();

function alternarModoSelecaoCartoes() {
    modoSelecaoCartoes = !modoSelecaoCartoes;
    if (!modoSelecaoCartoes) cartoesSelecionados.clear();
    atualizarBarraSelecaoCartoes();
    renderizarCartoesDoBaralho();
}

function cancelarSelecaoCartoes() {
    modoSelecaoCartoes = false;
    cartoesSelecionados.clear();
    atualizarBarraSelecaoCartoes();
    renderizarCartoesDoBaralho();
}

function toggleSelecaoCartao(id, marcado) {
    if (marcado) cartoesSelecionados.add(id);
    else cartoesSelecionados.delete(id);
    atualizarBarraSelecaoCartoes();
    renderizarCartoesDoBaralho();
}

// Alterna entre selecionar todos os cartões do baralho aberto e limpar a
// seleção — se já estiverem todos selecionados, o clique desmarca todos.
function alternarSelecaoTodosCartoes() {
    const todosJaSelecionados = cartoesDoBaralhoCache.length > 0
        && cartoesDoBaralhoCache.every(c => cartoesSelecionados.has(c._id));

    if (todosJaSelecionados) {
        cartoesSelecionados.clear();
    } else {
        cartoesDoBaralhoCache.forEach(c => cartoesSelecionados.add(c._id));
    }
    atualizarBarraSelecaoCartoes();
    renderizarCartoesDoBaralho();
}

function atualizarBarraSelecaoCartoes() {
    const btnToggle = document.getElementById('btn-toggle-selecao-cartoes');
    const acoes = document.getElementById('cartoes-selecao-acoes');
    const contador = document.getElementById('cartoes-selecao-contador');
    const btnTodos = document.getElementById('btn-selecionar-todos-cartoes');
    if (!btnToggle || !acoes) return;

    btnToggle.textContent = modoSelecaoCartoes ? '✖ Sair da seleção' : '☑️ Selecionar vários';
    acoes.style.display = modoSelecaoCartoes ? 'flex' : 'none';
    if (contador) contador.textContent = `${cartoesSelecionados.size} selecionado(s)`;

    if (btnTodos) {
        const todosJaSelecionados = cartoesDoBaralhoCache.length > 0
            && cartoesDoBaralhoCache.every(c => cartoesSelecionados.has(c._id));
        btnTodos.textContent = todosJaSelecionados ? '☐ Desmarcar todos' : '☑️ Selecionar todos';
    }
}

// --- MODAL: MOVER/COPIAR CARTÃO(ÕES) PRA OUTRO BARALHO ---
// O mesmo modal serve pro botão "↗️" de um cartão só e pra ação em massa —
// "moverEmMassaAtivo" decide se a confirmação usa o(s) cartão(ões)
// selecionado(s) ou só o cartaoParaMoverId de um clique individual.

let cartaoParaMoverId = null;
let moverEmMassaAtivo = false;

// Navegação por pastas pra escolher o baralho de destino — mesmo jeito da
// lista de baralhos (uma lista com todos os caminhos completos ficava
// impossível de usar com muitos baralhos). "moverNavCaminho" é a pasta aberta.
let moverNavCaminho = [];
let moverNavItens = [];

function moverNavMontarItens() {
    // Cada baralho tem o caminho completo [...caminho, nome]; a lista da pasta aberta
    // mostra só o PRÓXIMO nível. Um nome pode ser baralho E pasta ao mesmo tempo.
    const mapa = new Map();
    const P = moverNavCaminho;
    baralhosCache.forEach(b => {
        const cheio = [...(b.caminho || []), b.nome];
        if (cheio.length <= P.length || !P.every((seg, i) => cheio[i] === seg)) return;
        const nome = cheio[P.length];
        const reg = mapa.get(nome) || { nome, baralhoId: null, temFilhos: false };
        if (cheio.length === P.length + 1) reg.baralhoId = b._id;
        else reg.temFilhos = true;
        mapa.set(nome, reg);
    });
    return Array.from(mapa.values()).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }));
}

function preencherSelectDestinoCartao() {
    moverNavCaminho = [];
    document.getElementById('mover-cartao-destino-select').value = '';
    renderizarMoverNav();
}

function rotuloBaralhoPorId(id) {
    const b = baralhosCache.find(x => x._id === id);
    return b ? [...(b.caminho || []), b.nome].join(' › ') : '';
}

function renderizarMoverNav() {
    const lista = document.getElementById('mover-nav-lista');
    if (!lista) return;
    moverNavItens = moverNavMontarItens();
    const escolhido = document.getElementById('mover-cartao-destino-select').value;
    document.getElementById('mover-nav-caminho').textContent = moverNavCaminho.length ? moverNavCaminho.join(' › ') : 'Todos os baralhos';
    document.getElementById('mover-nav-voltar').style.visibility = moverNavCaminho.length ? 'visible' : 'hidden';
    lista.innerHTML = moverNavItens.length ? moverNavItens.map((it, i) => {
        // O baralho de onde os cartões saem não pode ser destino (mas dá pra entrar nele, se for pasta).
        const podeEscolher = it.baralhoId && it.baralhoId !== baralhoAtualId;
        const ehAtual = it.baralhoId && it.baralhoId === baralhoAtualId;
        const icone = it.temFilhos ? '📁' : '📘';
        const rotuloAcao = it.temFilhos && podeEscolher ? `<button type="button" class="btn-secundario" data-i="${i}" onclick="event.stopPropagation(); moverNavEscolher(this.dataset.i)">Escolher</button>` : '';
        return `<div class="mover-nav-item${it.baralhoId && it.baralhoId === escolhido ? ' escolhido' : ''}" data-i="${i}" onclick="moverNavClicar(this.dataset.i)">
            <span>${icone}</span>
            <span class="mover-nav-item-nome">${escaparHtml(it.nome)}${ehAtual ? ' <em>(baralho atual)</em>' : ''}</span>
            ${rotuloAcao}
            ${it.temFilhos ? '<span class="mover-nav-item-seta">›</span>' : ''}
        </div>`;
    }).join('') : '<div class="mover-nav-vazio">Nenhum baralho aqui.</div>';
    const destinoEl = document.getElementById('mover-nav-destino');
    destinoEl.innerHTML = escolhido ? `Destino: <strong>${escaparHtml(rotuloBaralhoPorId(escolhido))}</strong>` : 'Toque num baralho para escolher o destino.';
}

// Toque numa linha: entra na pasta (se tiver sub-itens) ou escolhe o baralho.
function moverNavClicar(i) {
    const it = moverNavItens[Number(i)];
    if (!it) return;
    if (it.temFilhos) {
        moverNavCaminho = [...moverNavCaminho, it.nome];
        renderizarMoverNav();
    } else {
        moverNavEscolher(i);
    }
}

function moverNavEscolher(i) {
    const it = moverNavItens[Number(i)];
    if (!it || !it.baralhoId || it.baralhoId === baralhoAtualId) return;
    document.getElementById('mover-cartao-destino-select').value = it.baralhoId;
    renderizarMoverNav();
}

function moverNavSubir() {
    moverNavCaminho = moverNavCaminho.slice(0, -1);
    renderizarMoverNav();
}

function abrirModalMoverCartao(id) {
    cartaoParaMoverId = id;
    moverEmMassaAtivo = false;
    preencherSelectDestinoCartao();
    document.getElementById('modal-mover-cartao-overlay').style.display = 'flex';
}

function abrirModalMoverCartaoEmMassa() {
    if (cartoesSelecionados.size === 0) return alert('Selecione ao menos um cartão primeiro.');
    cartaoParaMoverId = null;
    moverEmMassaAtivo = true;
    preencherSelectDestinoCartao();
    document.getElementById('modal-mover-cartao-overlay').style.display = 'flex';
}

function fecharModalMoverCartao() {
    cartaoParaMoverId = null;
    moverEmMassaAtivo = false;
    document.getElementById('modal-mover-cartao-overlay').style.display = 'none';
}

async function confirmarMoverCopiarCartao(mover) {
    const destinoId = document.getElementById('mover-cartao-destino-select').value;
    if (!destinoId) return alert('Escolha o baralho de destino (toque num baralho da lista).');

    try {
        let res;
        if (moverEmMassaAtivo) {
            if (cartoesSelecionados.size === 0) return;
            res = await fetch(`/api/flashcards/cards/${mover ? 'mover-em-massa' : 'copiar-em-massa'}`, {
                method: mover ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: Array.from(cartoesSelecionados), baralhoId: destinoId })
            });
        } else {
            if (!cartaoParaMoverId) return;
            res = await fetch(`/api/flashcards/cards/${cartaoParaMoverId}/${mover ? 'mover' : 'copiar'}`, {
                method: mover ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ baralhoId: destinoId })
            });
        }
        const dados = await res.json();
        if (!dados.success) {
            alert(dados.error || 'Não foi possível concluir a ação.');
            return;
        }
        const eraEmMassa = moverEmMassaAtivo;
        fecharModalMoverCartao();
        cancelarSelecaoCartoes();
        await abrirBaralho(baralhoAtualId);
        if (eraEmMassa && typeof dados.total === 'number') {
            alert(`${dados.total} cartão(ões) ${mover ? 'movido(s)' : 'copiado(s)'} com sucesso.`);
        }
    } catch (err) {
        console.error('Erro ao mover/copiar cartão:', err);
    }
}

// --- EXPORTAR / IMPORTAR BARALHO (JSON, pra compartilhar com outras pessoas) ---

async function exportarBaralhoAtual() {
    if (!baralhoAtualId) return;
    try {
        const res = await fetch(`/api/flashcards/baralhos/${baralhoAtualId}/exportar`);
        if (!res.ok) throw new Error('Falha ao exportar');
        const dados = await res.json();
        const baralho = baralhosCache.find(b => b._id === baralhoAtualId);
        const nomeArquivo = `baralho-${(baralho?.nome || 'checkestudos').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
        baixarArquivoJson(dados, nomeArquivo);
    } catch (err) {
        console.error('Erro ao exportar baralho:', err);
        alert('Não foi possível exportar esse baralho agora.');
    }
}

// Exporta uma pasta da árvore (e tudo que há dentro dela). chave vazia = todos os baralhos.
async function exportarPasta(chave) {
    try {
        const res = await fetch(`/api/flashcards/exportar-pasta?caminho=${encodeURIComponent(chave || '')}`);
        const dados = await res.json().catch(() => null);
        if (!res.ok || !dados || !dados.baralhos) throw new Error((dados && dados.error) || 'Falha ao exportar');
        const base = chave ? chave.split('::').pop() : 'todos-os-baralhos';
        baixarArquivoJson(dados, `baralho-${base.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`);
    } catch (err) {
        console.error('Erro ao exportar pasta:', err);
        alert(err.message && err.message !== 'Failed to fetch' ? err.message : 'Não foi possível exportar agora.');
    }
}

async function importarArquivoBaralho(event) {
    const arquivo = event.target.files[0];
    if (!arquivo) return;

    try {
        const texto = await arquivo.text();
        const dados = JSON.parse(texto);

        const pastaTexto = prompt('Importar dentro de qual pasta? (opcional — deixe em branco pra criar como baralho(s) raiz)', '');
        event.target.value = '';
        if (pastaTexto === null) return; // cancelou

        const pastaDestino = lerCaminhoDoCampoPasta(pastaTexto);

        const res = await fetch('/api/flashcards/baralhos/importar-json', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dados, pastaDestino })
        });
        if (res.status === 413) {
            alert('O arquivo é grande demais para importar de uma vez. Exporte por pastas menores (botão ⬇ de cada matéria) e importe uma a uma.');
            return;
        }
        const resultado = await res.json();

        if (!resultado.success) {
            alert(resultado.error || 'Não foi possível importar o arquivo.');
            return;
        }

        alert(`Importado! ${resultado.baralhosCriados} baralho(s) e ${resultado.cartoesCriados} cartão(ões) criados.`);
        await carregarFlashcards();
    } catch (err) {
        console.error('Erro ao importar baralho:', err);
        event.target.value = '';
        alert('Não foi possível importar esse arquivo — confira se é um JSON exportado pelo checkEstudos.');
    }
}

// --- SESSÃO DE REVISÃO (repetição espaçada, estilo SM-2/Anki) ---

// IDs dos baralhos envolvidos na sessão de revisão atual — um único id
// quando a revisão partiu de um baralho específico, ou vários quando
// partiu de "▶" numa pasta (revisando o tópico/subtópico inteiro).
let revisaoIdsAtual = [];

// Cartões já mostrados nesta sessão (o último é o que está na tela). Permite
// o "◀ Voltar" a um cartão anterior, respondido ou pulado.
let historicoRevisao = [];

async function buscarFilaRevisaoParaIds(ids) {
    const listas = await Promise.all(ids.map(async id => {
        try {
            const res = await fetch(`/api/flashcards/baralhos/${id}/revisar`);
            return await res.json();
        } catch (err) {
            console.error('Erro ao carregar cartões pra revisar:', err);
            return [];
        }
    }));
    return listas.flat().sort((a, b) => new Date(a.dataProximaRevisao) - new Date(b.dataProximaRevisao));
}

// Aceita tanto um único id de baralho quanto uma lista de ids (revisão de
// uma pasta/tópico inteiro, somando os cartões pendentes de todos eles).
async function iniciarRevisao(idOuIds) {
    const ids = Array.isArray(idOuIds) ? idOuIds : [idOuIds];
    filaRevisaoCache = await buscarFilaRevisaoParaIds(ids);
    filaAprendizadoCache = [];
    historicoRevisao = [];

    revisaoIdsAtual = ids;
    baralhoAtualId = ids.length === 1 ? ids[0] : null;
    if (filaRevisaoCache.length === 0) {
        alert('Não há cartões pendentes de revisão nesse baralho agora.');
        return;
    }

    mostrarTelaFlashcards('revisar');
    document.getElementById('flashcards-revisao-concluida').style.display = 'none';
    const aguardandoEl = document.getElementById('flashcards-revisao-aguardando');
    if (aguardandoEl) aguardandoEl.style.display = 'none';
    document.getElementById('flashcards-card-revisao').style.display = 'flex';
    document.getElementById('flashcards-respostas').style.display = 'none';
    const ultimaRespostaEl = document.getElementById('flashcards-revisar-ultima-resposta');
    if (ultimaRespostaEl) { ultimaRespostaEl.style.display = 'none'; ultimaRespostaEl.textContent = ''; }
    mostrarProximoCartaoRevisao();
}

// Habilita/desabilita "Voltar" e "Avançar" conforme o que existe pra navegar.
function atualizarNavRevisao() {
    const btnV = document.getElementById('flashcards-btn-voltar');
    const btnA = document.getElementById('flashcards-btn-avancar');
    // Com um cartão na tela ele é o último do histórico, então só dá pra voltar se houver outro antes.
    if (btnV) btnV.disabled = historicoRevisao.length < (cartaoRevisaoAtual ? 2 : 1);
    if (btnA) btnA.disabled = !cartaoRevisaoAtual;
}

// Pula o cartão atual sem responder: ele não é reagendado, segue pendente
// e volta na próxima sessão. Nesta sessão não reaparece sozinho.
function avancarCartaoRevisao() {
    if (!cartaoRevisaoAtual) return;
    mostrarProximoCartaoRevisao();
}

// Volta ao cartão anterior. O atual (ainda sem resposta) volta ao início
// da fila, pra não se perder. Se o anterior já tinha sido respondido, responder
// de novo conta como uma nova revisão dele.
function voltarCartaoRevisao() {
    const minimo = cartaoRevisaoAtual ? 2 : 1;
    if (historicoRevisao.length < minimo) return;
    if (cartaoRevisaoAtual) {
        historicoRevisao.pop();
        filaRevisaoCache.unshift(cartaoRevisaoAtual);
    }
    const anterior = historicoRevisao.pop();
    // Se o anterior estava na fila de aprendizado (foi respondido), tira de lá pra não duplicar.
    filaRevisaoCache = filaRevisaoCache.filter(c => c._id !== anterior._id);
    filaAprendizadoCache = filaAprendizadoCache.filter(c => c._id !== anterior._id);
    mostrarProximoCartaoRevisao(anterior);
}

function mostrarProximoCartaoRevisao(cartaoForcado) {
    if (timeoutProximoCartaoRevisao) {
        clearTimeout(timeoutProximoCartaoRevisao);
        timeoutProximoCartaoRevisao = null;
    }

    // A fila de aprendizado pode ter cartões com passos diferentes (1min,
    // 10min...), então essa (só ela, bem menor) precisa ficar ordenada por
    // horário pra sempre saber qual delas "vence" primeiro.
    filaAprendizadoCache.sort((a, b) => new Date(a.dataProximaRevisao) - new Date(b.dataProximaRevisao));

    const progresso = document.getElementById('flashcards-revisar-progresso');
    const totalRestante = filaRevisaoCache.length + filaAprendizadoCache.length;

    if (totalRestante === 0) {
        document.getElementById('flashcards-card-revisao').style.display = 'none';
        document.getElementById('flashcards-respostas').style.display = 'none';
        const aguardandoEl = document.getElementById('flashcards-revisao-aguardando');
        if (aguardandoEl) aguardandoEl.style.display = 'none';
        document.getElementById('flashcards-revisao-concluida').style.display = 'flex';
        if (progresso) progresso.textContent = '';
        cartaoRevisaoAtual = null;
        atualizarNavRevisao();
        return;
    }

    // Intercala: um cartão que voltou da fila de aprendizado e já "venceu"
    // tem prioridade sobre o próximo cartão ainda não visto — é isso que faz
    // um cartão errado (ex: passo de 1min) reaparecer NO MEIO do baralho,
    // pouco depois de errado, em vez de só no final, depois de todos os
    // outros já vistos (o que acontecia antes, porque a fila inteira era
    // reordenada pela data de próxima revisão, e cartões ainda não vistos
    // quase sempre têm essa data no passado — logo "furavam a fila" na
    // frente de qualquer cartão recém-errado, com data no futuro próximo).
    const proximoAprendizado = filaAprendizadoCache[0];
    const aprendizadoPronto = proximoAprendizado && new Date(proximoAprendizado.dataProximaRevisao).getTime() <= Date.now();

    let proximo;
    if (cartaoForcado && cartaoForcado._id) {
        proximo = cartaoForcado;
    } else if (aprendizadoPronto) {
        proximo = filaAprendizadoCache.shift();
    } else if (filaRevisaoCache.length > 0) {
        proximo = filaRevisaoCache.shift();
    } else {
        // Não sobrou cartão "novo" pra mostrar enquanto o(s) de aprendizado
        // não vencem — mostra um aviso e agenda pra continuar sozinho assim
        // que a hora chegar.
        const esperaMs = new Date(proximoAprendizado.dataProximaRevisao).getTime() - Date.now();
        cartaoRevisaoAtual = null;
        document.getElementById('flashcards-card-revisao').style.display = 'none';
        document.getElementById('flashcards-respostas').style.display = 'none';
        const aguardandoEl = document.getElementById('flashcards-revisao-aguardando');
        if (aguardandoEl) {
            aguardandoEl.style.display = 'flex';
            const tempoEl = document.getElementById('flashcards-revisao-aguardando-tempo');
            if (tempoEl) tempoEl.textContent = formatarIntervaloPreviewLocal(esperaMs);
        }
        if (progresso) progresso.textContent = `${totalRestante} restante${totalRestante === 1 ? '' : 's'}`;
        // Trava num teto alto só por segurança (setTimeout não aceita atraso
        // absurdamente grande) — na prática esses cartões são sempre de
        // minutos, nunca chega perto disso.
        timeoutProximoCartaoRevisao = setTimeout(() => mostrarProximoCartaoRevisao(), Math.min(esperaMs + 250, 2000000000));
        atualizarNavRevisao();
        return;
    }

    const aguardandoEl = document.getElementById('flashcards-revisao-aguardando');
    if (aguardandoEl) aguardandoEl.style.display = 'none';
    document.getElementById('flashcards-card-revisao').style.display = 'flex';

    cartaoRevisaoAtual = proximo;
    // Sem repetir o mesmo cartão no histórico (ex.: depois de editar, ele reaparece).
    historicoRevisao = historicoRevisao.filter(c => c._id !== proximo._id);
    historicoRevisao.push(proximo);
    atualizarNavRevisao();
    respostaRevisaoRevelada = false;
    const ehVF = cartaoRevisaoAtual.tipo === 'vf';

    if (progresso) progresso.textContent = `${totalRestante} restante${totalRestante === 1 ? '' : 's'}`;
    document.getElementById('flashcards-card-frente').innerHTML = cartaoRevisaoAtual.frente;
    document.getElementById('flashcards-card-frente').style.display = 'block';
    // Num cartão "vf", o "verso" guarda a Explicação (opcional) — se não
    // tiver nenhuma, não faz sentido mostrar o "(sem verso)" de sempre.
    document.getElementById('flashcards-card-verso').innerHTML = cartaoRevisaoAtual.verso || (ehVF ? '' : '<em>(sem verso)</em>');
    document.getElementById('flashcards-card-verso').style.display = 'none';
    document.getElementById('flashcards-card-verso').classList.remove('flashcards-card-verso-sozinho');

    // Num cartão "vf" não tem "toque pra ver a resposta" — os botões
    // Verdadeiro/Falso já ficam visíveis direto, e é neles que a pessoa
    // responde (ver responderVF).
    document.getElementById('flashcards-card-dica').style.display = ehVF ? 'none' : 'block';
    const botoesVF = document.getElementById('flashcards-vf-botoes');
    if (botoesVF) {
        botoesVF.style.display = ehVF ? 'flex' : 'none';
        botoesVF.querySelectorAll('.flashcards-vf-btn').forEach(btn => {
            btn.classList.remove('vf-correto', 'vf-errado', 'vf-resposta-certa');
            btn.disabled = false;
        });
    }
    document.getElementById('flashcards-respostas').style.display = 'none';

    // Mostra em cima de cada botão daqui a quanto tempo o cartão volta se
    // essa for a resposta escolhida — igual ao Anki ("<10min", "2 dias"...).
    const previews = cartaoRevisaoAtual.previews || {};
    [0, 1, 2, 3].forEach(q => {
        const el = document.getElementById(`flashcards-preview-${q}`);
        if (el) el.textContent = previews[q] || '';
    });

    // Mostra de qual baralho/tópico esse cartão é — útil sobretudo revisando
    // um tópico inteiro (vários baralhos de uma vez), pra saber onde está.
    const origemEl = document.getElementById('flashcards-revisar-origem');
    if (origemEl) {
        const baralho = baralhosCache.find(b => b._id === cartaoRevisaoAtual.baralhoId);
        origemEl.textContent = baralho ? '📘 ' + [...(baralho.caminho || []), baralho.nome].join(' › ') : '';
    }
}

function mostrarRespostaRevisao() {
    // Cartão "vf" não revela nada ao tocar no corpo do cartão — a resposta
    // só sai quando a pessoa clica em "Verdadeiro" ou "Falso" (ver
    // responderVF), então esse clique genérico não faz nada aqui.
    if (respostaRevisaoRevelada || !cartaoRevisaoAtual || cartaoRevisaoAtual.tipo === 'vf') return;
    respostaRevisaoRevelada = true;

    // Num cartão de omissão (cloze), a "frente" e o "verso" são a MESMA
    // frase — só muda o trecho que estava escondido (que no verso já vem
    // destacado em azul, pronto). Mostrar os dois juntos duplicava a frase
    // inteira na tela sem necessidade; nesse caso a gente troca a frente
    // pelo verso, em vez de empilhar os dois. Num cartão básico (pergunta
    // separada da resposta), continua mostrando os dois, porque aí o
    // conteúdo é mesmo diferente.
    if (cartaoRevisaoAtual.tipo === 'cloze') {
        document.getElementById('flashcards-card-frente').style.display = 'none';
        document.getElementById('flashcards-card-verso').classList.add('flashcards-card-verso-sozinho');
    }
    document.getElementById('flashcards-card-verso').style.display = 'block';
    document.getElementById('flashcards-card-dica').style.display = 'none';
    document.getElementById('flashcards-respostas').style.display = 'grid';
}

// Resposta de um cartão "vf": a pessoa clica em Verdadeiro ou Falso, o
// botão escolhido fica verde (acertou) ou vermelho (errou) — e, quando
// erra, o botão com a resposta certa também fica marcado, pra ela ver
// qual era. Depois disso libera a nota de dificuldade de sempre (Errei/
// Difícil/Bom/Fácil), igual nos outros tipos de cartão.
function responderVF(escolhaVerdadeiro) {
    if (respostaRevisaoRevelada || !cartaoRevisaoAtual || cartaoRevisaoAtual.tipo !== 'vf') return;
    respostaRevisaoRevelada = true;

    const respostaCerta = !!cartaoRevisaoAtual.respostaVF;
    const acertou = escolhaVerdadeiro === respostaCerta;

    const btnV = document.getElementById('flashcards-vf-btn-verdadeiro');
    const btnF = document.getElementById('flashcards-vf-btn-falso');
    const btnEscolhido = escolhaVerdadeiro ? btnV : btnF;
    const btnCerto = respostaCerta ? btnV : btnF;

    if (btnEscolhido) btnEscolhido.classList.add(acertou ? 'vf-correto' : 'vf-errado');
    if (!acertou && btnCerto) btnCerto.classList.add('vf-resposta-certa');
    if (btnV) btnV.disabled = true;
    if (btnF) btnF.disabled = true;

    // Se tiver uma Explicação (opcional) preenchida, mostra ela agora,
    // igual ao verso dos outros tipos de cartão.
    if (cartaoRevisaoAtual.verso) {
        document.getElementById('flashcards-card-verso').style.display = 'block';
    }
    document.getElementById('flashcards-respostas').style.display = 'grid';
}

const RESPOSTA_REVISAO_ROTULOS = ['❌ Errei', '😓 Difícil', '👍 Bom', '😄 Fácil'];

async function responderRevisao(qualidade) {
    if (!cartaoRevisaoAtual) return;
    const cartaoRespondido = cartaoRevisaoAtual;
    let cartaoAtualizado = null;

    try {
        const res = await fetch(`/api/flashcards/cards/${cartaoRespondido._id}/revisar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qualidade })
        });
        const dados = await res.json();
        if (dados && dados.cartao) cartaoAtualizado = dados.cartao;
    } catch (err) {
        console.error('Erro ao registrar revisão:', err);
    }

    // Mostra o resultado da resposta que acabou de ser dada (fica visível
    // até a próxima resposta) — usa o preview que já veio junto com o
    // cartão, calculado com o estado de ANTES de responder.
    const ultimaRespostaEl = document.getElementById('flashcards-revisar-ultima-resposta');
    if (ultimaRespostaEl) {
        const previewTexto = (cartaoRespondido.previews || {})[qualidade];
        ultimaRespostaEl.textContent = `${RESPOSTA_REVISAO_ROTULOS[qualidade]} — próxima revisão em ${previewTexto || '...'}`;
        ultimaRespostaEl.style.display = 'block';
    }

    // cartaoRespondido já saiu de qualquer fila no momento em que foi
    // mostrado (ver mostrarProximoCartaoRevisao) — só falta recolocá-lo na
    // fila de APRENDIZADO se ele ainda não tiver "graduado". Cartão ainda na
    // fase de aprendizado (passo em minutos — "Errei", "Difícil" ainda
    // repetindo passo, ou "Bom" indo pro próximo passo) volta com o novo
    // horário e os previews já recalculados, e intercala de volta na sessão
    // assim que a própria vez chegar — não precisa terminar tudo pra ele
    // reaparecer. Só quando "gradua" pra fase de revisão (dias) é que ele
    // sai de vez por hoje.
    if (cartaoAtualizado && cartaoAtualizado.estado === 'aprendendo') {
        filaAprendizadoCache.push(cartaoAtualizado);
    }

    mostrarProximoCartaoRevisao();
}

function sairRevisao() {
    if (timeoutProximoCartaoRevisao) {
        clearTimeout(timeoutProximoCartaoRevisao);
        timeoutProximoCartaoRevisao = null;
    }
    cartaoRevisaoAtual = null;
    filaRevisaoCache = [];
    filaAprendizadoCache = [];
    historicoRevisao = [];
    revisaoIdsAtual = [];
    carregarFlashcards();
}

// ==================================================================
// FORMATAÇÃO / UTILIDADES DE DATA E TEMPO
// ==================================================================

// Mesma lógica do formatarIntervaloPreview() do server.mjs, só que a
// partir de uma diferença em milissegundos já calculada no cliente — usada
// pra mostrar "volta em Xmin" na tela de espera da revisão (ver
// mostrarProximoCartaoRevisao()), sem precisar de outra chamada ao servidor.
function formatarIntervaloPreviewLocal(diffMs) {
    const diffMin = diffMs / 60000;
    if (diffMin < 60) return `<${Math.max(1, Math.ceil(diffMin))}min`;
    const diffHoras = diffMin / 60;
    if (diffHoras < 24) return `<${Math.max(1, Math.ceil(diffHoras))}h`;
    const diffDias = Math.max(1, Math.round(diffHoras / 24));
    return diffDias === 1 ? '1 dia' : `${diffDias} dias`;
}

function formatarHMS(totalMs) {
    const totalSeg = Math.floor(totalMs / 1000);
    const h = String(Math.floor(totalSeg / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSeg % 3600) / 60)).padStart(2, '0');
    const s = String(totalSeg % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
}

function formatarDuracaoCurta(segundos) {
    segundos = Math.round(segundos || 0);
    const h = Math.floor(segundos / 3600);
    const m = Math.round((segundos % 3600) / 60);
    if (h === 0) return `${m}min`;
    return `${h}h${String(m).padStart(2, '0')}min`;
}

// Segundos por página → texto legível ("1.2 min/página" ou "40s/página")
function formatarRitmo(segPorPagina) {
    if (segPorPagina >= 60) return `${(segPorPagina / 60).toFixed(1)} min/página`;
    return `${Math.round(segPorPagina)}s/página`;
}

// Data local no formato yyyy-mm-dd (evita problemas de fuso horário do toISOString)
function formatarDataISO(data) {
    const y = data.getFullYear();
    const m = String(data.getMonth() + 1).padStart(2, '0');
    const d = String(data.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

// ==================================================================
// CRONÔMETRO DE ESTUDO (modo Livre ou Pomodoro)
// ==================================================================
// Estado persistido no localStorage para sobreviver a um F5 / fechar aba:
//   status: "parado" | "rodando" | "pausado"
//   inicioSegmentoAtual: epoch ms de quando o trecho atual começou a rodar (null se não estiver rodando)
//   acumuladoMs: soma dos trechos já rodados antes do segmento atual (do TRECHO/fase atual)
//
// No modo Pomodoro, o cronômetro acima passa a medir só a fase em curso
// (foco ou pausa); o tempo de foco acumulado entre fases fica à parte, em
// pomodoroEstado.focoAcumuladoMs — é só isso que vira sessão de estudo.

const CRONOMETRO_KEY = 'cronometro_estado';
const MODO_CRONOMETRO_KEY = 'cronometro_modo';
const POMODORO_ESTADO_KEY = 'pomodoro_estado';
const POMODORO_CONFIG_KEY = 'pomodoro_config';

let cronometroEstado = { status: 'parado', inicioSegmentoAtual: null, acumuladoMs: 0 };
let cronometroIntervalId = null;

let pomodoroEstado = { fase: null, cicloAtual: 0, focoAcumuladoMs: 0 };
let pomodoroConfig = { focoMin: 25, pausaCurtaMin: 5, pausaLongaMin: 15, ciclosParaPausaLonga: 4 };

const NOMES_FASE_POMODORO = { 'foco': 'Foco', 'pausa-curta': 'Pausa curta', 'pausa-longa': 'Pausa longa' };

function obterModoCronometro() {
    try {
        return localStorage.getItem(MODO_CRONOMETRO_KEY) || 'livre';
    } catch (err) {
        return 'livre';
    }
}

function salvarCronometroEstado() {
    localStorage.setItem(CRONOMETRO_KEY, JSON.stringify(cronometroEstado));
}

function salvarPomodoroEstado() {
    localStorage.setItem(POMODORO_ESTADO_KEY, JSON.stringify(pomodoroEstado));
}

function salvarConfigPomodoro() {
    localStorage.setItem(POMODORO_CONFIG_KEY, JSON.stringify(pomodoroConfig));
}

function duracaoFaseAtualMs() {
    const minutos = pomodoroEstado.fase === 'foco' ? pomodoroConfig.focoMin
        : pomodoroEstado.fase === 'pausa-longa' ? pomodoroConfig.pausaLongaMin
        : pomodoroConfig.pausaCurtaMin;
    return (Number(minutos) || 1) * 60 * 1000;
}

// Escolhe o modo (Livre/Pomodoro). Só é permitido trocar com o cronômetro
// parado, pra não perder o que já está em andamento.
function definirModoCronometro(modo) {
    if (cronometroEstado.status !== 'parado') return;
    try { localStorage.setItem(MODO_CRONOMETRO_KEY, modo); } catch (err) { /* segue sem salvar */ }
    renderizarConfigPomodoroInputs();
    atualizarBotoesCronometro();
    atualizarDisplayCronometro();
}

function renderizarConfigPomodoroInputs() {
    const linhaModo = document.getElementById('timer-modo-row');
    const config = document.getElementById('pomodoro-config');
    const btnLivre = document.getElementById('btn-modo-livre');
    const btnPomodoro = document.getElementById('btn-modo-pomodoro');
    if (!linhaModo) return;

    const modo = obterModoCronometro();
    if (btnLivre) btnLivre.classList.toggle('ativo', modo === 'livre');
    if (btnPomodoro) btnPomodoro.classList.toggle('ativo', modo === 'pomodoro');

    // Configuração de minutos só faz sentido editar com tudo parado —
    // mudar no meio de uma fase em andamento seria confuso.
    if (config) config.style.display = (modo === 'pomodoro' && cronometroEstado.status === 'parado') ? 'flex' : 'none';

    const inputFoco = document.getElementById('pomodoro-foco-min');
    const inputPausaCurta = document.getElementById('pomodoro-pausa-curta-min');
    const inputPausaLonga = document.getElementById('pomodoro-pausa-longa-min');
    if (inputFoco) inputFoco.value = pomodoroConfig.focoMin;
    if (inputPausaCurta) inputPausaCurta.value = pomodoroConfig.pausaCurtaMin;
    if (inputPausaLonga) inputPausaLonga.value = pomodoroConfig.pausaLongaMin;
}

function salvarConfigPomodoroInputs() {
    const foco = parseInt(document.getElementById('pomodoro-foco-min').value) || 25;
    const pausaCurta = parseInt(document.getElementById('pomodoro-pausa-curta-min').value) || 5;
    const pausaLonga = parseInt(document.getElementById('pomodoro-pausa-longa-min').value) || 15;
    pomodoroConfig = { ...pomodoroConfig, focoMin: foco, pausaCurtaMin: pausaCurta, pausaLongaMin: pausaLonga };
    salvarConfigPomodoro();
}

function restaurarCronometro() {
    try {
        const salvo = JSON.parse(localStorage.getItem(CRONOMETRO_KEY));
        if (salvo) cronometroEstado = salvo;
    } catch (err) { /* estado inválido, ignora */ }

    try {
        const salvo = JSON.parse(localStorage.getItem(POMODORO_ESTADO_KEY));
        if (salvo) pomodoroEstado = salvo;
    } catch (err) { /* estado inválido, ignora */ }

    try {
        const salvo = JSON.parse(localStorage.getItem(POMODORO_CONFIG_KEY));
        if (salvo) pomodoroConfig = { ...pomodoroConfig, ...salvo };
    } catch (err) { /* estado inválido, ignora */ }

    renderizarConfigPomodoroInputs();
    atualizarBotoesCronometro();
    atualizarDisplayCronometro();

    if (cronometroEstado.status === 'rodando') {
        iniciarIntervaloCronometro();
    }
}

// Elapsed da fase/trecho atual (o que o mostrador conta)
function calcularElapsedMs() {
    let total = cronometroEstado.acumuladoMs;
    if (cronometroEstado.status === 'rodando' && cronometroEstado.inicioSegmentoAtual) {
        total += Date.now() - cronometroEstado.inicioSegmentoAtual;
    }
    return total;
}

// Total de tempo de FOCO já acumulado no pomodoro atual (o que vira sessão de
// estudo ao finalizar) — soma das fases de foco já completas mais a fase de
// foco em andamento agora, se for o caso (pausas nunca contam).
function calcularFocoTotalPomodoroMs() {
    let total = pomodoroEstado.focoAcumuladoMs || 0;
    // Conta o trecho de foco em andamento (rodando) ou recém-pausado (o valor
    // já está acumulado em cronometroEstado.acumuladoMs nesse caso).
    if (pomodoroEstado.fase === 'foco' && (cronometroEstado.status === 'rodando' || cronometroEstado.status === 'pausado')) {
        total += calcularElapsedMs();
    }
    return total;
}

function atualizarDisplayCronometro() {
    const display = document.getElementById('timer-display');
    const cicloInfo = document.getElementById('pomodoro-ciclo-info');
    const bolhaTempo = document.getElementById('timer-bolha-tempo');
    if (!display) return;

    if (obterModoCronometro() === 'pomodoro' && pomodoroEstado.fase) {
        const restanteMs = Math.max(duracaoFaseAtualMs() - calcularElapsedMs(), 0);
        display.textContent = formatarHMS(restanteMs);
        if (cicloInfo) {
            cicloInfo.style.display = 'inline';
            cicloInfo.textContent = `${NOMES_FASE_POMODORO[pomodoroEstado.fase]} · ciclo ${pomodoroEstado.cicloAtual + 1} · foco total: ${formatarHMS(calcularFocoTotalPomodoroMs())}`;
        }
    } else {
        display.textContent = formatarHMS(calcularElapsedMs());
        if (cicloInfo) cicloInfo.style.display = 'none';
    }

    if (bolhaTempo) bolhaTempo.textContent = display.textContent;
}

function atualizarBotoesCronometro() {
    const btnIniciar = document.getElementById('btn-timer-iniciar');
    const btnPausar = document.getElementById('btn-timer-pausar');
    const btnRetomar = document.getElementById('btn-timer-retomar');
    const btnFinalizar = document.getElementById('btn-timer-finalizar');
    const label = document.getElementById('timer-status-label');
    const card = document.getElementById('timer-card');
    const bolha = document.getElementById('timer-bolha');
    const bolhaIcone = document.getElementById('timer-bolha-icone');
    if (!btnIniciar) return;

    const modo = obterModoCronometro();
    const emPomodoro = modo === 'pomodoro';

    btnIniciar.style.display = cronometroEstado.status === 'parado' ? 'inline-flex' : 'none';
    btnPausar.style.display = cronometroEstado.status === 'rodando' ? 'inline-flex' : 'none';
    btnRetomar.style.display = cronometroEstado.status === 'pausado' ? 'inline-flex' : 'none';
    // No pomodoro, "Finalizar" também aparece parado, desde que já tenha algum
    // foco acumulado (senão não tem o que salvar como sessão ainda).
    const temFocoParaSalvar = emPomodoro && calcularFocoTotalPomodoroMs() > 0;
    btnFinalizar.style.display = (cronometroEstado.status !== 'parado' || temFocoParaSalvar) ? 'inline-flex' : 'none';
    // "Descartar" aparece junto com o "Finalizar": só faz sentido quando há
    // algo em andamento (ou foco acumulado de pomodoro) pra jogar fora.
    const btnDescartar = document.getElementById('btn-timer-descartar');
    if (btnDescartar) btnDescartar.style.display = btnFinalizar.style.display;

    if (emPomodoro && pomodoroEstado.fase) {
        btnIniciar.textContent = `▶ Iniciar ${NOMES_FASE_POMODORO[pomodoroEstado.fase].toLowerCase()}`;
    } else {
        btnIniciar.textContent = '▶ Iniciar';
    }

    if (card) card.classList.toggle('timer-rodando', cronometroEstado.status === 'rodando');
    if (card) card.classList.toggle('timer-pausado', cronometroEstado.status === 'pausado');
    if (bolha) bolha.classList.toggle('timer-rodando', cronometroEstado.status === 'rodando');
    if (bolha) bolha.classList.toggle('timer-pausado', cronometroEstado.status === 'pausado');
    if (bolhaIcone) {
        bolhaIcone.textContent = cronometroEstado.status === 'rodando' ? (emPomodoro && pomodoroEstado.fase === 'foco' ? '🍅' : '▶')
            : cronometroEstado.status === 'pausado' ? '⏸'
            : '⏱';
    }

    if (label) {
        if (emPomodoro && pomodoroEstado.fase) {
            label.textContent = cronometroEstado.status === 'rodando' ? `${pomodoroEstado.fase === 'foco' ? '🍅 Focando' : '☕ Em pausa'}...`
                : cronometroEstado.status === 'pausado' ? 'Pausado'
                : `Pronto para ${NOMES_FASE_POMODORO[pomodoroEstado.fase].toLowerCase()}`;
        } else {
            label.textContent = cronometroEstado.status === 'rodando' ? 'Estudando agora...'
                : cronometroEstado.status === 'pausado' ? 'Pausado'
                : 'Pronto para começar';
        }
    }

    renderizarConfigPomodoroInputs();
}

// Abre/fecha o painel completo do cronômetro (a bolha flutuante fica sempre
// visível mostrando o tempo; clicar nela revela os controles normais).
function alternarPainelTimer() {
    const card = document.getElementById('timer-card');
    if (!card) return;
    card.style.display = card.style.display === 'flex' ? 'none' : 'flex';
}

function iniciarIntervaloCronometro() {
    if (cronometroIntervalId) clearInterval(cronometroIntervalId);
    cronometroIntervalId = setInterval(() => {
        atualizarDisplayCronometro();
        verificarTransicaoPomodoro();
    }, 1000);
}

function pararIntervaloCronometro() {
    if (cronometroIntervalId) clearInterval(cronometroIntervalId);
    cronometroIntervalId = null;
}

// Sem assinatura ativa (modo somente leitura) o cronômetro não deve nem
// começar: a sessão não poderia ser salva no fim e o aluno perderia o tempo.
// Mostra a tela de assinatura em vez de iniciar.
function cronometroBloqueadoPorAssinatura() {
    const s = statusAssinatura;
    if (s && s.cobrancaAtiva && !s.acesso) {
        abrirPaywall();
        return true;
    }
    return false;
}

function iniciarCronometro() {
    if (cronometroBloqueadoPorAssinatura()) return;
    if (obterModoCronometro() === 'pomodoro' && !pomodoroEstado.fase) {
        // Início de um pomodoro novo (não é retomada de uma fase seguinte)
        pomodoroEstado = { fase: 'foco', cicloAtual: 0, focoAcumuladoMs: 0 };
        salvarPomodoroEstado();
    }
    cronometroEstado = { status: 'rodando', inicioSegmentoAtual: Date.now(), acumuladoMs: 0 };
    salvarCronometroEstado();
    atualizarBotoesCronometro();
    atualizarDisplayCronometro();
    iniciarIntervaloCronometro();
}

function pausarCronometro() {
    if (cronometroEstado.status !== 'rodando') return;
    cronometroEstado.acumuladoMs += Date.now() - cronometroEstado.inicioSegmentoAtual;
    cronometroEstado.inicioSegmentoAtual = null;
    cronometroEstado.status = 'pausado';
    salvarCronometroEstado();
    pararIntervaloCronometro();
    atualizarBotoesCronometro();
    atualizarDisplayCronometro();
}

function retomarCronometro() {
    if (cronometroEstado.status !== 'pausado') return;
    cronometroEstado.status = 'rodando';
    cronometroEstado.inicioSegmentoAtual = Date.now();
    salvarCronometroEstado();
    atualizarBotoesCronometro();
    iniciarIntervaloCronometro();
}

// Descartar o cronômetro/pomodoro (ex.: foi iniciado sem querer). Pede
// confirmação, mostrando quanto tempo seria perdido, e depois zera tudo
// SEM salvar sessão de estudo.
function abrirModalDescartarCronometro() {
    const emPomodoro = obterModoCronometro() === 'pomodoro';
    const totalMs = emPomodoro ? calcularFocoTotalPomodoroMs() : calcularElapsedMs();
    const texto = document.getElementById('descartar-cronometro-texto');
    if (texto) {
        texto.textContent = `Você vai perder ${formatarHMS(totalMs)} de tempo registrado e nenhuma sessão de estudo será salva. Essa ação não pode ser desfeita.`;
    }
    document.getElementById('modal-descartar-cronometro-overlay').style.display = 'flex';
}

function fecharModalDescartarCronometro() {
    document.getElementById('modal-descartar-cronometro-overlay').style.display = 'none';
}

function confirmarDescartarCronometro() {
    fecharModalDescartarCronometro();
    resetarCronometro();
}

function resetarCronometro() {
    cronometroEstado = { status: 'parado', inicioSegmentoAtual: null, acumuladoMs: 0 };
    salvarCronometroEstado();
    pomodoroEstado = { fase: null, cicloAtual: 0, focoAcumuladoMs: 0 };
    salvarPomodoroEstado();
    pararIntervaloCronometro();
    atualizarBotoesCronometro();
    atualizarDisplayCronometro();
}

// Checa, a cada segundo, se a fase atual do pomodoro já bateu o tempo
// configurado; se sim, fecha a fase (soma no foco acumulado, se era foco),
// decide a próxima fase e PARA o cronômetro — a próxima fase só começa
// quando o usuário clicar em "Iniciar" de novo, pra não rodar sem controle
// com a aba em segundo plano.
function verificarTransicaoPomodoro() {
    if (obterModoCronometro() !== 'pomodoro' || cronometroEstado.status !== 'rodando' || !pomodoroEstado.fase) return;

    const elapsed = calcularElapsedMs();
    if (elapsed < duracaoFaseAtualMs()) return;

    const faseQueTerminou = pomodoroEstado.fase;
    if (faseQueTerminou === 'foco') {
        pomodoroEstado.focoAcumuladoMs = (pomodoroEstado.focoAcumuladoMs || 0) + duracaoFaseAtualMs();
        pomodoroEstado.cicloAtual += 1;
        const pausaLonga = pomodoroEstado.cicloAtual % pomodoroConfig.ciclosParaPausaLonga === 0;
        pomodoroEstado.fase = pausaLonga ? 'pausa-longa' : 'pausa-curta';
    } else {
        pomodoroEstado.fase = 'foco';
    }
    salvarPomodoroEstado();

    cronometroEstado = { status: 'parado', inicioSegmentoAtual: null, acumuladoMs: 0 };
    salvarCronometroEstado();
    pararIntervaloCronometro();
    atualizarBotoesCronometro();
    atualizarDisplayCronometro();

    mostrarToastPomodoro(
        faseQueTerminou === 'foco'
            ? `🍅 Foco concluído! Hora de ${pomodoroEstado.fase === 'pausa-longa' ? 'uma pausa longa' : 'uma pausa curta'}.`
            : '☕ Pausa concluída! Hora de focar de novo.'
    );
}

let pomodoroToastTimeoutId = null;

function mostrarToastPomodoro(mensagem) {
    const toast = document.getElementById('pomodoro-toast');
    if (toast) {
        toast.textContent = mensagem;
        toast.style.display = 'block';
        if (pomodoroToastTimeoutId) clearTimeout(pomodoroToastTimeoutId);
        pomodoroToastTimeoutId = setTimeout(() => { toast.style.display = 'none'; }, 6000);
    }

    tocarBipPomodoro();

    try {
        if (typeof Notification !== 'undefined') {
            if (Notification.permission === 'granted') {
                new Notification('checkEstudos', { body: mensagem });
            } else if (Notification.permission !== 'denied') {
                Notification.requestPermission();
            }
        }
    } catch (err) { /* notificações indisponíveis, segue só com o toast */ }
}

// Bipe curto e simples via Web Audio API — não depende de nenhum arquivo de som.
function tocarBipPomodoro() {
    try {
        const AudioContextClasse = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClasse) return;
        const ctx = new AudioContextClasse();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.6);
    } catch (err) { /* áudio indisponível, segue só com o toast/notificação */ }
}

// ==================================================================
// TIPOS DE ESTUDO (simulado, resumo, leitura, etc. — editáveis)
// ==================================================================

let tiposEstudoDisponiveis = [];
let tipoEstudoSelecionadoId = null;

async function carregarTiposEstudo() {
    try {
        const res = await fetch('/api/tipos-estudo');
        tiposEstudoDisponiveis = await res.json();
    } catch (err) {
        console.error("Erro ao carregar tipos de estudo:", err);
        tiposEstudoDisponiveis = [];
    }
}

function renderizarChipsTipos() {
    const container = document.getElementById('tipos-estudo-chips');
    if (!container) return;
    container.innerHTML = tiposEstudoDisponiveis.map(tipo => `
        <button type="button" class="tipo-chip ${tipo._id === tipoEstudoSelecionadoId ? 'ativo' : ''}"
            onclick="selecionarTipoEstudo('${tipo._id}')">${tipo.nome}</button>
    `).join('');
}

function selecionarTipoEstudo(id) {
    tipoEstudoSelecionadoId = id;
    renderizarChipsTipos();
    atualizarCampoExtra();
}

function tipoEstudoAtual() {
    return tiposEstudoDisponiveis.find(t => t._id === tipoEstudoSelecionadoId);
}

function atualizarCampoExtra() {
    const tipo = tipoEstudoAtual();
    const campoQuestoes = document.getElementById('campo-extra-questoes');
    const campoPaginas = document.getElementById('campo-extra-paginas');
    campoQuestoes.style.display = tipo && tipo.campoExtra === 'questoes' ? 'block' : 'none';
    campoPaginas.style.display = tipo && tipo.campoExtra === 'paginas' ? 'block' : 'none';
    if (tipo && tipo.campoExtra === 'paginas') atualizarRitmoLeitura();
}

function atualizarResultadoQuestoes() {
    const acertos = parseInt(document.getElementById('sessao-acertos').value) || 0;
    const erros = parseInt(document.getElementById('sessao-erros').value) || 0;
    const total = acertos + erros;
    const resultado = document.getElementById('questoes-resultado');
    if (!resultado) return;
    resultado.textContent = total > 0 ? `${total} questões · ${Math.round((acertos / total) * 100)}% de acerto` : '—';
}

// Mostra o ritmo de leitura (tempo médio por página) em tempo real, enquanto o
// usuário preenche a duração e a quantidade de páginas lidas na sessão.
function atualizarRitmoLeitura() {
    const el = document.getElementById('ritmo-leitura');
    if (!el) return;
    const duracaoSegundos = obterDuracaoSegundosInputs();
    const paginas = parseInt(document.getElementById('sessao-paginas').value) || 0;
    if (duracaoSegundos <= 0 || paginas <= 0) {
        el.textContent = '';
        return;
    }
    el.textContent = `⏱ Ritmo desta sessão: ${formatarRitmo(duracaoSegundos / paginas)}`;
}

// --- Modal de gerenciamento de tipos de estudo ---

function abrirModalTipos() {
    renderizarListaTiposEstudo();
    document.getElementById('modal-tipos-overlay').style.display = 'flex';
}

function fecharModalTipos() {
    document.getElementById('modal-tipos-overlay').style.display = 'none';
}

function renderizarListaTiposEstudo() {
    const lista = document.getElementById('lista-tipos-estudo');
    if (!lista) return;
    lista.innerHTML = tiposEstudoDisponiveis.map(tipo => `
        <div class="tipo-estudo-linha">
            <input type="text" value="${tipo.nome}" onchange="renomearTipoEstudo('${tipo._id}', this.value)">
            <select onchange="alterarCampoExtraTipo('${tipo._id}', this.value)">
                <option value="nenhum" ${tipo.campoExtra === 'nenhum' ? 'selected' : ''}>Nenhum</option>
                <option value="questoes" ${tipo.campoExtra === 'questoes' ? 'selected' : ''}>Acertos/Erros</option>
                <option value="paginas" ${tipo.campoExtra === 'paginas' ? 'selected' : ''}>Páginas lidas</option>
            </select>
            <button class="btn-delete" onclick="excluirTipoEstudo('${tipo._id}')">🗑️</button>
        </div>
    `).join('');
}

async function criarTipoEstudo() {
    const nome = document.getElementById('novo-tipo-nome').value.trim();
    const campoExtra = document.getElementById('novo-tipo-campo-extra').value;
    if (!nome) return alert("Digite um nome para o novo tipo de estudo!");

    await fetch('/api/tipos-estudo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome, campoExtra })
    });

    document.getElementById('novo-tipo-nome').value = '';
    await carregarTiposEstudo();
    renderizarListaTiposEstudo();
    renderizarChipsTipos();
}

async function renomearTipoEstudo(id, novoNome) {
    if (!novoNome.trim()) return;
    await fetch(`/api/tipos-estudo/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: novoNome.trim() })
    });
    await carregarTiposEstudo();
    renderizarChipsTipos();
}

async function alterarCampoExtraTipo(id, campoExtra) {
    await fetch(`/api/tipos-estudo/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campoExtra })
    });
    await carregarTiposEstudo();
    atualizarCampoExtra();
}

async function excluirTipoEstudo(id) {
    if (!confirm("Excluir este tipo de estudo? Sessões já registradas com ele serão mantidas no histórico.")) return;
    await fetch(`/api/tipos-estudo/${id}`, { method: 'DELETE' });
    if (tipoEstudoSelecionadoId === id) tipoEstudoSelecionadoId = null;
    await carregarTiposEstudo();
    renderizarListaTiposEstudo();
    renderizarChipsTipos();
}

// ==================================================================
// MODAL: CRIAR / EDITAR SESSÃO DE ESTUDO
// ==================================================================

// Chaves de seleção: o id do tópico (quando ele não tem subtópicos), ou
// "topicoId::subtopicoId" (quando a pessoa marcou um subtópico específico).
let topicosSelecionadosSessao = new Set();
// Id da sessão em edição (null quando o modal está criando uma sessão nova)
let idSessaoEmEdicao = null;
// Tópicos/subtópicos da sessão em edição que não existem mais no plano
// selecionado no modal (apagados ou desvinculados) — preservados ao salvar.
let topicosExtrasSessaoEmEdicao = [];
// Tópicos disponíveis pro plano selecionado NO MODAL — independente do
// plano/aba aberta no resto do app, já que a pessoa pode finalizar uma
// sessão de um plano diferente do que está vendo no momento.
let sessaoTopicosDisponiveis = [];
// Guarda qual plano está carregado no momento no modal (pra poder reverter o
// <select> se a pessoa cancelar a troca por ter seleção em andamento).
let sessaoPlanoCarregadoAtual = null;
// Estado (só de tela, reseta a cada abertura do modal) de quais matérias e
// tópicos-com-subtópicos estão expandidos na árvore de seleção.
let sessaoMateriasExpandidas = new Set();
let sessaoTopicosExpandidos = new Set();

function obterDuracaoSegundosInputs() {
    const h = parseInt(document.getElementById('sessao-duracao-horas').value) || 0;
    const m = parseInt(document.getElementById('sessao-duracao-minutos').value) || 0;
    return h * 3600 + m * 60;
}

function construirFimAPartirDoInput() {
    const dataStr = document.getElementById('sessao-data').value; // yyyy-mm-dd
    const agora = new Date();
    if (!dataStr) return agora;
    const [y, m, d] = dataStr.split('-').map(Number);
    return new Date(y, m - 1, d, agora.getHours(), agora.getMinutes(), agora.getSeconds());
}

// Valor especial do <select> pra "Todos os planos" — não é o nome de um
// plano de verdade (evita colidir com um plano que a pessoa batize de
// "Todos"), só um sinalizador pro resto do código saber que é pra buscar
// tópicos de TODOS os planos ao mesmo tempo.
const SESSAO_PLANO_TODOS = '__todos__';

// Preenche o seletor "Edital (plano)" do modal de sessão com "Todos os
// planos" + os planos disponíveis, selecionando o nome informado (se
// existir na lista, ou o próprio "Todos").
function preencherSeletorPlanoSessao(nomeSelecionado) {
    const select = document.getElementById('sessao-plano-select');
    if (!select) return;
    const opcaoTodos = `<option value="${SESSAO_PLANO_TODOS}">Todos os planos</option>`;
    const opcoesPlanos = planosDisponiveis.map(p =>
        `<option value="${p.nome.replace(/"/g, '&quot;')}">${p.nome}</option>`
    ).join('');
    select.innerHTML = opcaoTodos + opcoesPlanos;
    if (nomeSelecionado === SESSAO_PLANO_TODOS || planosDisponiveis.some(p => p.nome === nomeSelecionado)) {
        select.value = nomeSelecionado;
    } else {
        select.value = SESSAO_PLANO_TODOS;
    }
}

// Busca os tópicos a mostrar no modal pro plano selecionado — ou de TODOS os
// planos do usuário, se "Todos os planos" estiver escolhido.
async function buscarTopicosDoPlanoSessao(nomePlano) {
    try {
        const url = nomePlano === SESSAO_PLANO_TODOS ? '/api/edital' : `/api/edital?plano=${encodeURIComponent(nomePlano)}`;
        const res = await fetch(url);
        return await res.json();
    } catch (err) {
        console.error('Erro ao carregar tópicos do plano selecionado:', err);
        return [];
    }
}

function abrirModalSessao() {
    // Congela o cronômetro enquanto o usuário preenche os detalhes da sessão
    if (cronometroEstado.status === 'rodando') pausarCronometro();

    // Fecha o painel flutuante do cronômetro (se estiver aberto) — não faz
    // sentido os dois abertos ao mesmo tempo.
    const timerCard = document.getElementById('timer-card');
    if (timerCard) timerCard.style.display = 'none';

    idSessaoEmEdicao = null;
    topicosExtrasSessaoEmEdicao = [];
    document.getElementById('modal-sessao-titulo').textContent = 'Finalizar sessão de estudo';
    document.getElementById('btn-salvar-sessao').textContent = 'Salvar sessão';

    // No modo Pomodoro, só o tempo de FOCO acumulado vira sessão de estudo
    // (as pausas ficam de fora da duração sugerida).
    const elapsedMs = obterModoCronometro() === 'pomodoro' ? calcularFocoTotalPomodoroMs() : calcularElapsedMs();
    document.getElementById('sessao-duracao-horas').value = Math.floor(elapsedMs / 3600000);
    document.getElementById('sessao-duracao-minutos').value = Math.round((elapsedMs % 3600000) / 60000);
    document.getElementById('sessao-data').value = formatarDataISO(new Date());

    // Por padrão mostra os tópicos de TODOS os planos (mais fácil de achar o
    // tópico certo sem ter que lembrar em qual plano ele está) — a pessoa
    // pode filtrar por um plano específico no seletor, se quiser.
    preencherSeletorPlanoSessao(SESSAO_PLANO_TODOS);
    sessaoPlanoCarregadoAtual = SESSAO_PLANO_TODOS;
    sessaoTopicosDisponiveis = [];
    buscarTopicosDoPlanoSessao(SESSAO_PLANO_TODOS).then(itens => {
        sessaoTopicosDisponiveis = itens;
        renderizarTopicosSessao(document.getElementById('sessao-busca-topicos').value);
    });
    topicosSelecionadosSessao = new Set();
    sessaoMateriasExpandidas = new Set();
    sessaoTopicosExpandidos = new Set();

    tipoEstudoSelecionadoId = null;
    renderizarChipsTipos();
    atualizarCampoExtra();

    document.getElementById('sessao-acertos').value = '';
    document.getElementById('sessao-erros').value = '';
    document.getElementById('sessao-paginas').value = '';
    document.getElementById('sessao-observacoes').value = '';
    document.getElementById('sessao-busca-topicos').value = '';
    document.getElementById('sessao-revisao-check').checked = false;
    document.getElementById('sessao-revisao-dias').value = 7;
    document.getElementById('revisao-dias-row').style.display = 'none';
    atualizarResultadoQuestoes();
    atualizarRitmoLeitura();
    atualizarPreviewRevisao();

    renderizarTopicosSessao();

    document.getElementById('modal-sessao-overlay').style.display = 'flex';
}

// Chamado quando a pessoa troca o plano/edital no select do modal — busca os
// tópicos daquele plano (sem afetar a aba de Edital aberta no resto do app)
// e limpa a seleção de tópicos, já que ela é específica de cada plano.
async function trocarPlanoSessaoModal() {
    const select = document.getElementById('sessao-plano-select');
    if (!select) return;
    const novoPlano = select.value;

    if (topicosSelecionadosSessao.size > 0) {
        if (!confirm('Trocar o plano/edital vai limpar os tópicos selecionados até agora. Continuar?')) {
            select.value = sessaoPlanoCarregadoAtual || novoPlano;
            return;
        }
    }

    sessaoTopicosDisponiveis = await buscarTopicosDoPlanoSessao(novoPlano);

    sessaoPlanoCarregadoAtual = novoPlano;
    topicosSelecionadosSessao = new Set();
    topicosExtrasSessaoEmEdicao = [];
    sessaoMateriasExpandidas = new Set();
    sessaoTopicosExpandidos = new Set();
    renderizarTopicosSessao(document.getElementById('sessao-busca-topicos').value);
}

// Abre o mesmo modal, mas pré-preenchido para editar uma sessão já registrada
// (usada pelo botão de editar no histórico de sessões). É assíncrona porque
// busca os tópicos do plano AO QUAL A SESSÃO PERTENCE (que pode não ser o
// plano/aba aberto no momento no resto do app).
async function abrirModalEdicaoSessao(id) {
    const sessao = sessoesCache.find(s => s._id === id);
    if (!sessao) return;

    idSessaoEmEdicao = id;
    document.getElementById('modal-sessao-titulo').textContent = 'Editar sessão de estudo';
    document.getElementById('btn-salvar-sessao').textContent = 'Salvar alterações';

    const h = Math.floor(sessao.duracaoSegundos / 3600);
    const m = Math.round((sessao.duracaoSegundos % 3600) / 60);
    document.getElementById('sessao-duracao-horas').value = h;
    document.getElementById('sessao-duracao-minutos').value = m;
    document.getElementById('sessao-data').value = formatarDataISO(new Date(sessao.fim));

    // O plano da sessão é descoberto pelos TÓPICOS dela (sessao.plano só guarda o plano que estava
    // aberto na hora de salvar — por isso editar uma sessão do ENAM caía no TRT). Se os tópicos
    // pertencem a vários planos, prefere o plano aberto na tela, depois o salvo na sessão.
    let planoDaSessao = planosDisponiveis.some(p => p.nome === sessao.plano) ? sessao.plano : planoAtual;
    try {
        const todos = await (await fetch('/api/edital')).json();
        const ids = new Set((sessao.topicos || []).map(t => t.topicoId));
        const candidatos = [];
        todos.filter(i => ids.has(i._id)).forEach(i => (i.planos || []).forEach(p => { if (!candidatos.includes(p)) candidatos.push(p); }));
        const valido = candidatos.filter(p => planosDisponiveis.some(x => x.nome === p));
        if (valido.length && !valido.includes(planoDaSessao)) {
            planoDaSessao = valido.includes(planoAtual) ? planoAtual : valido[0];
        } else if (valido.length > 1 && valido.includes(planoAtual)) {
            planoDaSessao = planoAtual;
        }
    } catch (err) { console.error('Erro ao descobrir o plano da sessão:', err); }
    preencherSeletorPlanoSessao(planoDaSessao);
    sessaoPlanoCarregadoAtual = planoDaSessao;
    try {
        const res = await fetch(`/api/edital?plano=${encodeURIComponent(planoDaSessao)}`);
        sessaoTopicosDisponiveis = await res.json();
    } catch (err) {
        console.error('Erro ao carregar tópicos do plano da sessão:', err);
        sessaoTopicosDisponiveis = [];
    }

    const topicosDaSessao = sessao.topicos || [];
    topicosSelecionadosSessao = new Set(
        topicosDaSessao.map(t => t.subtopicoId ? `${t.topicoId}::${t.subtopicoId}` : t.topicoId)
    );

    // Preserva tópicos/subtópicos que já não existem mais no plano da sessão
    // (apagados ou desvinculados), pra não perdê-los ao salvar.
    topicosExtrasSessaoEmEdicao = topicosDaSessao.filter(t => {
        const item = sessaoTopicosDisponiveis.find(i => i._id === t.topicoId);
        if (!item) return true;
        if (t.subtopicoId) {
            return !(Array.isArray(item.subtopicos) && item.subtopicos.some(s => s.id === t.subtopicoId));
        }
        // Selecionado como tópico inteiro na época, mas hoje esse tópico virou
        // um container de subtópicos — preserva como estava, em vez de sumir.
        return Array.isArray(item.subtopicos) && item.subtopicos.length > 0;
    });

    // Já abre expandido nas matérias/tópicos que tiverem algo selecionado,
    // pra pessoa ver de cara o que estava marcado antes.
    sessaoMateriasExpandidas = new Set();
    sessaoTopicosExpandidos = new Set();
    sessaoTopicosDisponiveis.forEach(item => {
        const selecionadoInteiro = topicosSelecionadosSessao.has(item._id);
        const temSubSelecionado = Array.isArray(item.subtopicos) &&
            item.subtopicos.some(s => topicosSelecionadosSessao.has(`${item._id}::${s.id}`));
        if (selecionadoInteiro || temSubSelecionado) {
            sessaoMateriasExpandidas.add(item.materia);
            if (temSubSelecionado) sessaoTopicosExpandidos.add(item._id);
        }
    });

    tipoEstudoSelecionadoId = sessao.tipoEstudoId;
    renderizarChipsTipos();
    atualizarCampoExtra();

    document.getElementById('sessao-acertos').value = sessao.acertos ?? '';
    document.getElementById('sessao-erros').value = sessao.erros ?? '';
    document.getElementById('sessao-paginas').value = sessao.paginasLidas ?? '';
    document.getElementById('sessao-observacoes').value = sessao.observacoes || '';
    document.getElementById('sessao-busca-topicos').value = '';
    document.getElementById('sessao-revisao-check').checked = !!(sessao.revisao && sessao.revisao.agendada);
    document.getElementById('sessao-revisao-dias').value = (sessao.revisao && sessao.revisao.dias) || 7;

    atualizarResultadoQuestoes();
    atualizarRitmoLeitura();
    atualizarPreviewRevisao();

    renderizarTopicosSessao();

    document.getElementById('modal-sessao-overlay').style.display = 'flex';
}

function fecharModalSessao() {
    document.getElementById('modal-sessao-overlay').style.display = 'none';
}

// Conta quantos itens marcáveis (o tópico inteiro, ou seus subtópicos um a
// um) estão selecionados dentro de um tópico — usado pro contador ao lado
// do nome da matéria/tópico na árvore.
function contarSelecionadosItemSessao(item) {
    if (Array.isArray(item.subtopicos) && item.subtopicos.length > 0) {
        return item.subtopicos.filter(s => topicosSelecionadosSessao.has(`${item._id}::${s.id}`)).length;
    }
    return topicosSelecionadosSessao.has(item._id) ? 1 : 0;
}

// Renderiza um tópico dentro da árvore de seleção — como um checkbox simples
// (sem subtópicos) ou como um nó expansível com um checkbox por subtópico
// (mesma lógica de "quem tem subtópicos não tem check próprio" do Edital).
function renderizarItemTopicoSessao(item, forcarExpandido) {
    const temSubtopicos = Array.isArray(item.subtopicos) && item.subtopicos.length > 0;

    if (!temSubtopicos) {
        return `
            <label class="sessao-topico-item">
                <input type="checkbox" value="${item._id}" ${topicosSelecionadosSessao.has(item._id) ? 'checked' : ''}
                    onchange="toggleTopicoSessao('${item._id}')">
                ${escaparHtml(item.topico)}
            </label>
        `;
    }

    const expandido = forcarExpandido || sessaoTopicosExpandidos.has(item._id);
    const selecionados = item.subtopicos.filter(s => topicosSelecionadosSessao.has(`${item._id}::${s.id}`)).length;

    return `
        <div class="sessao-topico-com-subtopicos">
            <div class="sessao-topico-titulo" onclick="toggleTopicoSessaoExpandido('${item._id}')">
                <span class="seta-sessao">${expandido ? '▾' : '▸'}</span>
                <span class="sessao-topico-titulo-texto">${escaparHtml(item.topico)}</span>
                <span class="sessao-subtopicos-contador">${selecionados}/${item.subtopicos.length}</span>
            </div>
            ${expandido ? `
                <div class="sessao-subtopicos-lista">
                    ${item.subtopicos.map(sub => `
                        <label class="sessao-topico-item sessao-subtopico-item">
                            <input type="checkbox" value="${sub.id}" ${topicosSelecionadosSessao.has(`${item._id}::${sub.id}`) ? 'checked' : ''}
                                onchange="toggleSubtopicoSessao('${item._id}', '${sub.id}')">
                            ${escaparHtml(sub.texto)}
                        </label>
                    `).join('')}
                </div>
            ` : ''}
        </div>
    `;
}

// Árvore de seleção: Matéria → Tópico → Subtópico, cada nível expansível —
// com busca ativa, tudo fica forçado expandido pra não esconder resultados.
function renderizarTopicosSessao(filtro) {
    const container = document.getElementById('sessao-topicos-lista');
    if (!container) return;

    const termo = (filtro || '').toLowerCase();
    const grupos = sessaoTopicosDisponiveis.reduce((acc, item) => {
        const combinaSubtopico = Array.isArray(item.subtopicos) && item.subtopicos.some(s => s.texto.toLowerCase().includes(termo));
        const combina = !termo || item.materia.toLowerCase().includes(termo) || item.topico.toLowerCase().includes(termo) || combinaSubtopico;
        if (!combina) return acc;
        acc[item.materia] = acc[item.materia] || [];
        acc[item.materia].push(item);
        return acc;
    }, {});

    const materias = Object.keys(grupos).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    let html = '';

    if (materias.length === 0 && topicosExtrasSessaoEmEdicao.length === 0) {
        html = `<div class="sessao-topicos-vazio">Nenhum tópico encontrado. Cadastre tópicos na aba Edital.</div>`;
    } else {
        const forcarExpandido = !!termo;

        html = materias.map(materia => {
            const expandida = forcarExpandido || sessaoMateriasExpandidas.has(materia);
            const totalSelecionados = grupos[materia].reduce((n, item) => n + contarSelecionadosItemSessao(item), 0);
            const materiaEscapada = escaparParaOnclick(materia);

            return `
                <div class="sessao-materia-grupo">
                    <div class="sessao-materia-titulo" onclick="toggleMateriaSessaoExpandida('${materiaEscapada}')">
                        <span class="seta-sessao">${expandida ? '▾' : '▸'}</span>
                        <span>${escaparHtml(materia)}</span>
                        ${totalSelecionados > 0 ? `<span class="sessao-selecionados-badge">${totalSelecionados}</span>` : ''}
                    </div>
                    ${expandida ? `
                        <div class="sessao-materia-topicos">
                            ${grupos[materia].map(item => renderizarItemTopicoSessao(item, forcarExpandido)).join('')}
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');

        if (topicosExtrasSessaoEmEdicao.length > 0) {
            html += `
                <div class="sessao-materia-grupo">
                    <div class="sessao-materia-titulo sessao-materia-titulo-fixa">Outros (fora do edital atual)</div>
                    <div class="sessao-materia-topicos">
                        ${topicosExtrasSessaoEmEdicao.map(t => `
                            <label class="sessao-topico-item sessao-topico-item-fixo">
                                <input type="checkbox" checked disabled>
                                ${t.subtopicoId ? (t.subtopico || t.topico) : t.topico}
                                <span class="sessao-topico-materia-extra">(${t.materia}${t.subtopicoId ? ` → ${t.topico}` : ''})</span>
                            </label>
                        `).join('')}
                    </div>
                </div>
            `;
        }
    }

    container.innerHTML = html;
}

function filtrarTopicosSessao() {
    renderizarTopicosSessao(document.getElementById('sessao-busca-topicos').value);
}

function toggleMateriaSessaoExpandida(materia) {
    if (sessaoMateriasExpandidas.has(materia)) sessaoMateriasExpandidas.delete(materia);
    else sessaoMateriasExpandidas.add(materia);
    renderizarTopicosSessao(document.getElementById('sessao-busca-topicos').value);
}

function toggleTopicoSessaoExpandido(topicoId) {
    if (sessaoTopicosExpandidos.has(topicoId)) sessaoTopicosExpandidos.delete(topicoId);
    else sessaoTopicosExpandidos.add(topicoId);
    renderizarTopicosSessao(document.getElementById('sessao-busca-topicos').value);
}

function toggleTopicoSessao(id) {
    if (topicosSelecionadosSessao.has(id)) topicosSelecionadosSessao.delete(id);
    else topicosSelecionadosSessao.add(id);
    renderizarTopicosSessao(document.getElementById('sessao-busca-topicos').value);
}

function toggleSubtopicoSessao(topicoId, subId) {
    const chave = `${topicoId}::${subId}`;
    if (topicosSelecionadosSessao.has(chave)) topicosSelecionadosSessao.delete(chave);
    else topicosSelecionadosSessao.add(chave);
    renderizarTopicosSessao(document.getElementById('sessao-busca-topicos').value);
}

function atualizarPreviewRevisao() {
    const marcado = document.getElementById('sessao-revisao-check').checked;
    document.getElementById('revisao-dias-row').style.display = marcado ? 'flex' : 'none';
    if (!marcado) return;

    const dias = parseInt(document.getElementById('sessao-revisao-dias').value) || 7;
    const data = new Date(Date.now() + dias * 24 * 60 * 60 * 1000);
    document.getElementById('revisao-preview').textContent = `→ ${data.toLocaleDateString('pt-BR')}`;
}

async function salvarSessao() {
    if (!tipoEstudoSelecionadoId) return alert("Selecione o tipo de estudo!");
    const tipo = tipoEstudoAtual();
    if (!tipo) return alert("Tipo de estudo inválido — selecione novamente.");

    const duracaoSegundos = obterDuracaoSegundosInputs();
    if (duracaoSegundos <= 0) return alert("Informe a duração da sessão (horas e/ou minutos)!");

    const fim = construirFimAPartirDoInput();
    const inicio = new Date(fim.getTime() - duracaoSegundos * 1000);

    // Monta a lista de tópicos/subtópicos selecionados: um tópico sem
    // subtópicos entra inteiro (topicoId), um tópico com subtópicos entra
    // um item por subtópico marcado (topicoId + subtopicoId).
    const topicos = [];
    sessaoTopicosDisponiveis.forEach(item => {
        if (Array.isArray(item.subtopicos) && item.subtopicos.length > 0) {
            item.subtopicos.forEach(sub => {
                if (topicosSelecionadosSessao.has(`${item._id}::${sub.id}`)) {
                    topicos.push({
                        topicoId: item._id, materia: item.materia, topico: item.topico,
                        subtopicoId: sub.id, subtopico: sub.texto
                    });
                }
            });
        } else if (topicosSelecionadosSessao.has(item._id)) {
            topicos.push({ topicoId: item._id, materia: item.materia, topico: item.topico });
        }
    });
    topicosExtrasSessaoEmEdicao.forEach(t => {
        const jaExiste = topicos.find(x => x.topicoId === t.topicoId && x.subtopicoId === t.subtopicoId);
        if (!jaExiste) topicos.push(t);
    });

    const revisaoMarcada = document.getElementById('sessao-revisao-check').checked;
    const revisaoDias = parseInt(document.getElementById('sessao-revisao-dias').value) || 7;

    // "Todos os planos" é só um jeito de FILTRAR/ACHAR o tópico na hora de
    // marcar — não é um plano de verdade, então nunca pode ser salvo como o
    // "plano" da sessão (isso é usado como fallback pra sessões sem tópico
    // vinculado a nenhum plano específico; salvar "__todos__" ali faria a
    // sessão sumir de todas as telas de plano). Cai pro plano que está aberto
    // no resto do app nesse caso.
    const planoSelecionadoBruto = document.getElementById('sessao-plano-select').value;
    const planoSelecionadoModal = (planoSelecionadoBruto && planoSelecionadoBruto !== SESSAO_PLANO_TODOS)
        ? planoSelecionadoBruto
        : planoAtual;

    const corpo = {
        inicio: inicio.toISOString(),
        fim: fim.toISOString(),
        duracaoSegundos,
        plano: planoSelecionadoModal,
        tipoEstudoId: tipo._id,
        tipoEstudoNome: tipo.nome,
        topicos,
        acertos: tipo.campoExtra === 'questoes' ? document.getElementById('sessao-acertos').value : null,
        erros: tipo.campoExtra === 'questoes' ? document.getElementById('sessao-erros').value : null,
        paginasLidas: tipo.campoExtra === 'paginas' ? document.getElementById('sessao-paginas').value : null,
        observacoes: document.getElementById('sessao-observacoes').value,
        revisao: { agendada: revisaoMarcada, dias: revisaoDias }
    };

    if (idSessaoEmEdicao) {
        await fetch(`/api/sessoes/${idSessaoEmEdicao}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(corpo)
        });
    } else {
        await fetch('/api/sessoes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(corpo)
        });
    }

    const eraNova = !idSessaoEmEdicao;
    fecharModalSessao();
    idSessaoEmEdicao = null;
    if (eraNova) resetarCronometro();

    await atualizarStreak();
    if (viewAtual === 'estudos') await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();
}

// ==================================================================
// PAINEL "ESTUDOS": REVISÕES E HISTÓRICO
// ==================================================================

let sessoesCache = []; // sessões do plano atualmente selecionado

async function carregarSessoesPlanoAtual() {
    try {
        const res = await fetch(`/api/sessoes?plano=${encodeURIComponent(planoAtual)}&limite=1000`);
        sessoesCache = await res.json();
    } catch (err) {
        console.error("Erro ao carregar sessões:", err);
        sessoesCache = [];
    }
}

async function carregarPainelEstudos() {
    await carregarSessoesPlanoAtual();
    renderizarHistorico();
    await carregarRevisoes();
}

// Rótulo do cabeçalho de cada grupo de data — "Hoje" / "Ontem" / dia da
// semana + data, igual à ordenação por data do Windows Explorer.
function rotuloDataHistorico(data) {
    const hojeISO = formatarDataISO(new Date());
    const ontemISO = formatarDataISO(new Date(Date.now() - 24 * 60 * 60 * 1000));
    const iso = formatarDataISO(data);
    if (iso === hojeISO) return 'Hoje';
    if (iso === ontemISO) return 'Ontem';
    const rotulo = data.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
    return rotulo.charAt(0).toUpperCase() + rotulo.slice(1);
}

// Agrupa os tópicos de uma sessão pela matéria de cada um (ex: "Direito
// Constitucional: Controle de Constitucionalidade, Direitos Fundamentais")
// — antes só aparecia o nome do tópico, sem dar pra saber de cara a matéria
// sem abrir a sessão.
function formatarTopicosSessao(topicos) {
    if (!topicos || topicos.length === 0) return 'Sem tópicos vinculados';
    const porMateria = new Map();
    topicos.forEach(t => {
        const materia = (t.materia || '').trim();
        const chave = materia || '__sem_materia__';
        if (!porMateria.has(chave)) porMateria.set(chave, { materia, nomes: [] });
        porMateria.get(chave).nomes.push(t.topico);
    });
    return [...porMateria.values()]
        .map(({ materia, nomes }) => materia ? `${materia}: ${nomes.join(', ')}` : nomes.join(', '))
        .join(' · ');
}

function renderizarCardHistorico(s) {
    const data = new Date(s.fim);
    const horario = data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const topicosTexto = formatarTopicosSessao(s.topicos);
    let desempenho = '';
    if (s.acertos !== null && s.acertos !== undefined) {
        desempenho = `<span class="historico-badge">✔️ ${s.acertos} / ❌ ${s.erros || 0}</span>`;
    } else if (s.paginasLidas !== null && s.paginasLidas !== undefined) {
        const ritmoTxt = (s.duracaoSegundos > 0 && s.paginasLidas > 0)
            ? ` · ${formatarRitmo(s.duracaoSegundos / s.paginasLidas)}`
            : '';
        desempenho = `<span class="historico-badge">📖 ${s.paginasLidas} pág.${ritmoTxt}</span>`;
    }

    return `
        <div class="historico-item" onclick="this.classList.toggle('expandido')" title="Toque para ver os tópicos completos">
            <div class="historico-item-topo">
                <span class="historico-tipo">${s.tipoEstudoNome || 'Outro'}</span>
                <span class="historico-duracao">${formatarDuracaoCurta(s.duracaoSegundos)}</span>
                <span class="historico-data" title="Horário">${horario}</span>
                <div class="historico-item-acoes">
                    <button class="btn-edit historico-editar" onclick="event.stopPropagation(); abrirModalEdicaoSessao('${s._id}')">✎</button>
                    <button class="btn-delete historico-excluir" onclick="event.stopPropagation(); excluirSessao('${s._id}')">🗑️</button>
                </div>
            </div>
            <div class="historico-topicos" title="${topicosTexto}">${topicosTexto}</div>
            ${desempenho}
            ${s.observacoes ? `<div class="historico-obs">"${s.observacoes}"</div>` : ''}
        </div>
    `;
}

// Agrupa o histórico por data (já vem do servidor ordenado do mais recente
// pro mais antigo) — cada grupo de data vira uma "linha" com cabeçalho
// (Hoje/Ontem/dia da semana), e só cartões da MESMA data ficam lado a lado
// dentro dela, igual a ordenação por data do Windows Explorer.
function renderizarHistorico() {
    const lista = document.getElementById('lista-historico');
    if (!lista) return;

    if (sessoesCache.length === 0) {
        lista.innerHTML = `<div class="lista-vazia">Nenhuma sessão registrada ainda neste plano. Inicie o cronômetro para começar!</div>`;
        return;
    }

    const sessoes = sessoesCache.slice(0, 60);
    const grupos = [];
    let grupoAtual = null;
    sessoes.forEach(s => {
        const dataItem = new Date(s.fim);
        const iso = formatarDataISO(dataItem);
        if (!grupoAtual || grupoAtual.iso !== iso) {
            grupoAtual = { iso, data: dataItem, itens: [] };
            grupos.push(grupoAtual);
        }
        grupoAtual.itens.push(s);
    });

    lista.innerHTML = grupos.map(grupo => {
        const totalSegundosDia = grupo.itens.reduce((soma, s) => soma + (s.duracaoSegundos || 0), 0);
        return `
        <div class="historico-data-grupo">
            <div class="historico-data-cabecalho">
                <span>${rotuloDataHistorico(grupo.data)}</span>
                <span class="historico-data-cabecalho-total">⏱ ${formatarDuracaoCurta(totalSegundosDia)} no dia</span>
            </div>
            <div class="historico-data-linha">
                ${grupo.itens.map(s => renderizarCardHistorico(s)).join('')}
            </div>
        </div>
    `;
    }).join('');
}

async function excluirSessao(id) {
    if (!confirm("Excluir esta sessão do histórico?")) return;
    await fetch(`/api/sessoes/${id}`, { method: 'DELETE' });
    await atualizarStreak();
    await carregarPainelEstudos();
    if (viewAtual === 'resumo') await carregarResumo();
}

async function carregarRevisoes() {
    let revisoes = [];
    try {
        const res = await fetch(`/api/revisoes?plano=${encodeURIComponent(planoAtual)}`);
        revisoes = await res.json();
    } catch (err) {
        console.error("Erro ao carregar revisões:", err);
    }

    const lista = document.getElementById('lista-revisoes');
    if (!lista) return;

    if (revisoes.length === 0) {
        lista.innerHTML = `<div class="lista-vazia">Nenhuma revisão pendente. 🎉</div>`;
        return;
    }

    const hoje = new Date();
    lista.innerHTML = revisoes.map(r => {
        const dataRevisao = new Date(r.revisao.dataRevisao);
        const atrasada = dataRevisao < hoje;
        const topicosTexto = r.topicos && r.topicos.length > 0
            ? r.topicos.map(t => t.topico).join(', ')
            : 'Sem tópicos vinculados';

        return `
            <div class="revisao-card ${atrasada ? 'revisao-atrasada' : ''}">
                <div class="revisao-card-topo">
                    <span class="revisao-card-tipo">${r.tipoEstudoNome || 'Estudo'}</span>
                    <span class="revisao-card-data">${atrasada ? '⚠️ Atrasada — ' : ''}${dataRevisao.toLocaleDateString('pt-BR')}</span>
                </div>
                <div class="revisao-card-topicos" title="${topicosTexto}">${topicosTexto}</div>
                <button class="revisao-concluir-btn" onclick="concluirRevisao('${r._id}')">✔ Marcar como revisado</button>
            </div>
        `;
    }).join('');
}

async function concluirRevisao(id) {
    await fetch(`/api/revisoes/${id}/concluir`, { method: 'PUT' });
    await carregarRevisoes();
}

// ==================================================================
// RESUMO: DASHBOARD, GRÁFICO DE 30 DIAS, MATÉRIAS E OFENSIVA
// ==================================================================

let materiasCores = {};    // { "Português": "#2563eb", ... }
let materiaCorEmEdicao = null;
let sessoesTodasCache = []; // todas as sessões, de todos os planos (só para a ofensiva)

const PALETA_PADRAO_MATERIAS = [
    '#2563eb', '#7c3aed', '#22c55e', '#f59e0b', '#ef4444',
    '#06b6d4', '#ec4899', '#84cc16', '#6366f1', '#f97316'
];

const PALETA_PADRAO_TIPOS = [
    '#0891b2', '#db2777', '#65a30d', '#9333ea', '#ea580c',
    '#0d9488', '#4f46e5', '#ca8a04', '#dc2626', '#059669'
];

// Hash simples e estável (mesma string → sempre o mesmo índice), usado para
// dar uma cor padrão consistente a matérias/tipos que o usuário não personalizou.
function hashStringParaIndice(str, tamanhoPaleta) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return hash % tamanhoPaleta;
}

function corDaMateria(materia) {
    if (materiasCores[materia]) return materiasCores[materia];
    return PALETA_PADRAO_MATERIAS[hashStringParaIndice(materia, PALETA_PADRAO_MATERIAS.length)];
}

function corDoTipo(tipoNome) {
    return PALETA_PADRAO_TIPOS[hashStringParaIndice(tipoNome || 'Outro', PALETA_PADRAO_TIPOS.length)];
}

// Divide a duração de uma sessão igualmente entre as matérias dos tópicos que
// ela tocou, para que a soma por matéria nunca ultrapasse o tempo realmente
// estudado (evita "inflar" o total ao empilhar várias matérias no gráfico).
function distribuirSegundosPorMateria(sessao) {
    const materias = Array.from(new Set((sessao.topicos || []).map(t => t.materia)));
    if (materias.length === 0) return {};
    const partes = sessao.duracaoSegundos / materias.length;
    const resultado = {};
    materias.forEach(m => { resultado[m] = partes; });
    return resultado;
}

async function carregarMateriasCores() {
    try {
        const res = await fetch('/api/materias-cor');
        const lista = await res.json();
        materiasCores = {};
        lista.forEach(m => { materiasCores[m.materia] = m.cor; });
    } catch (err) {
        console.error("Erro ao carregar cores das matérias:", err);
    }
}

function configurarSeletorCorMateria() {
    const input = document.getElementById('color-picker-oculto');
    if (!input) return;
    input.addEventListener('change', async (e) => {
        if (!materiaCorEmEdicao) return;
        const cor = e.target.value;
        materiasCores[materiaCorEmEdicao] = cor;
        renderizarIndicadoresMaterias();
        await fetch('/api/materias-cor', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ materia: materiaCorEmEdicao, cor })
        });
    });
}

function abrirSeletorCorMateria(materia) {
    materiaCorEmEdicao = materia;
    const input = document.getElementById('color-picker-oculto');
    input.value = materiasCores[materia] || '#2563eb';
    input.click();
}

// Escopo do Resumo: "geral" (todos os planos/editais) ou o nome de um plano
// específico. Independente do "planoAtual" da barra lateral — esse seletor
// vive só na página de Resumo e não afeta Edital/Estudos/registro de sessão.
let resumoEscopo = localStorage.getItem('resumo_escopo') || 'geral';

function renderizarSeletorEscopoResumo() {
    const row = document.getElementById('resumo-escopo-row');
    if (!row) return;

    // Se o plano salvo como escopo não existe mais, volta pro geral.
    if (resumoEscopo !== 'geral' && !planosDisponiveis.some(p => p.nome === resumoEscopo)) {
        resumoEscopo = 'geral';
        localStorage.setItem('resumo_escopo', resumoEscopo);
    }

    const pills = [`
        <button type="button" class="escopo-pill${resumoEscopo === 'geral' ? ' ativo' : ''}" onclick="definirEscopoResumo('geral')">
            <span class="escopo-pill-icone">🌐</span> Geral
        </button>
    `].concat(planosDisponiveis.map(plano => `
        <button type="button" class="escopo-pill${resumoEscopo === plano.nome ? ' ativo' : ''}" onclick="definirEscopoResumo('${plano.nome.replace(/'/g, "\\'")}')">
            <span class="escopo-pill-icone">📘</span> ${plano.nome}
        </button>
    `));

    row.innerHTML = pills.join('');
}

async function definirEscopoResumo(escopo) {
    if (escopo === resumoEscopo) return;
    resumoEscopo = escopo;
    localStorage.setItem('resumo_escopo', resumoEscopo);
    await carregarResumo();
}

async function carregarSessoesResumo() {
    try {
        const url = resumoEscopo === 'geral'
            ? `/api/sessoes?limite=3000`
            : `/api/sessoes?plano=${encodeURIComponent(resumoEscopo)}&limite=3000`;
        const res = await fetch(url);
        sessoesCache = await res.json();
    } catch (err) {
        console.error("Erro ao carregar sessões do resumo:", err);
        sessoesCache = [];
    }
}

async function carregarResumo() {
    renderizarSeletorEscopoResumo();
    await Promise.all([carregarSessoesResumo(), carregarMateriasCores(), atualizarStreak()]);
    renderizarFraseDoDia();
    carregarAgendaResumo();
    renderizarDashboardResumo();
    renderizarGraficoTrintaDias();
    renderizarConquistas();
    // Gráficos por matéria/tipo, tempo por matéria e os mapas de dificuldades
    // agora vivem na aba Estatísticas (ver carregarEstatisticas).
}

// ==================================================================
// FRASE MOTIVACIONAL DO DIA (Resumo)
// ==================================================================
// Lista fixa e curta, sem IA (custo zero). A frase muda a cada dia: o índice
// vem do número do dia no calendário local, então é a mesma o dia todo.
const FRASES_MOTIVACIONAIS = [
    'Um pouquinho por dia vale mais do que muito de vez em quando.',
    'A aprovação é construída nos dias em que dá preguiça de estudar.',
    'Constância vence talento. Continue.',
    'Hoje é mais um passo rumo à posse.',
    'Não precisa estar perfeito, precisa estar em movimento.',
    'Cada questão resolvida é uma a menos entre você e a vaga.',
    'Quem estuda hoje agradece amanhã.',
    'Descanse se precisar, mas não desista.',
    'O edital parece grande, mas ele cabe em um tópico de cada vez.',
    'Seu futuro eu está torcendo por você agora.',
    'Errar na hora de estudar é melhor do que errar na prova.',
    'Disciplina é fazer mesmo sem vontade. Você consegue.',
    'Foco no processo: a aprovação vem como consequência.',
    'Pequenas vitórias diárias viram uma grande aprovação.',
    'Respire fundo, abra o material e comece. O resto vem.',
    'Todo mundo que passou já esteve exatamente onde você está.',
    'Vinte minutos hoje já contam. Comece.',
    'Seu esforço de hoje ninguém tira de você.',
    'A dúvida de hoje é o acerto da prova.',
    'Não compare o seu capítulo 1 com o capítulo 10 de outra pessoa.',
    'Revisar é o que transforma estudo em memória.',
    'Menos desculpas, mais questões. Bora!',
    'A posse está mais perto do que ontem.',
    'Um dia de cada vez, um tópico de cada vez.',
    'Você já chegou mais longe do que pensa.',
    'Cansaço passa, aprovação fica.',
    'Estudar também é cuidar de quem você vai ser.',
    'Mantenha a ofensiva acesa: hoje conta!',
    'Quem persiste, passa.',
    'Acredite no processo. Ele funciona.'
];

function renderizarFraseDoDia() {
    const el = document.getElementById('resumo-frase');
    if (!el) return;
    const d = new Date();
    // dias desde 01/01/1970 no fuso local (evita trocar a frase às 21h por causa do UTC)
    const diaNumero = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    el.textContent = '💬 ' + FRASES_MOTIVACIONAIS[diaNumero % FRASES_MOTIVACIONAIS.length];
}

// ==================================================================
// PERÍODO DO GRÁFICO DO RESUMO (7 ou 30 dias; padrão 7)
// ==================================================================
let resumoPeriodoDias = (function () {
    try { return localStorage.getItem('resumo_periodo_dias') === '30' ? 30 : 7; } catch (e) { return 7; }
})();

function definirPeriodoResumo(dias) {
    resumoPeriodoDias = dias === 30 ? 30 : 7;
    try { localStorage.setItem('resumo_periodo_dias', String(resumoPeriodoDias)); } catch (e) { /* sem storage: só não lembra */ }
    renderizarGraficoTrintaDias();
}

// ==================================================================
// QUAIS MAPAS DE DIFICULDADE APARECEM EM ESTATÍSTICAS (Configurações)
// ==================================================================
// Salvo por aparelho (mesmo padrão do tamanho do texto). Padrão: tópicos e
// provas/súmulas ligados; flashcards desligado.
const MAPAS_PREFS_PADRAO = { sessoes: true, questoes: true, flashcards: false };

function lerMapasPrefs() {
    try {
        const salvo = JSON.parse(localStorage.getItem('mapas_prefs') || '{}');
        return { ...MAPAS_PREFS_PADRAO, ...salvo };
    } catch (e) {
        return { ...MAPAS_PREFS_PADRAO };
    }
}

function definirMapaPref(chave, ligado) {
    const prefs = lerMapasPrefs();
    prefs[chave] = !!ligado;
    try { localStorage.setItem('mapas_prefs', JSON.stringify(prefs)); } catch (e) { /* sem storage */ }
}

function sincronizarMapasPrefsUI() {
    const prefs = lerMapasPrefs();
    ['sessoes', 'questoes', 'flashcards'].forEach(k => {
        const el = document.getElementById('config-mapa-' + k);
        if (el) el.checked = !!prefs[k];
    });
}

// ==================================================================
// MAPA DE DIFICULDADES DOS FLASHCARDS (baralhos com mais "Errei"/"Difícil")
// ==================================================================
async function renderizarMapaDificuldadesFlashcards() {
    const container = document.getElementById('mapa-dificuldades-flashcards');
    if (!container) return;

    let lista = [];
    try {
        const res = await fetch('/api/flashcards/dificuldades');
        lista = await res.json();
    } catch (err) {
        console.error('Erro ao carregar mapa de dificuldades dos flashcards:', err);
    }

    if (!Array.isArray(lista) || lista.length === 0) {
        container.innerHTML = `<div class="lista-vazia">Ainda não há revisões suficientes. Aparece aqui quando você errar cartões que já tinha aprendido (cartões novos não contam).</div>`;
        return;
    }

    container.innerHTML = lista.map(b => {
        const perc = Math.round(b.taxaErro * 100);
        const subtitulo = b.caminho.length > 0 ? b.caminho.join(' › ') : (b.materia || '');
        return `
            <div class="dificuldade-linha">
                <div class="dificuldade-nomes">
                    <div class="dificuldade-topico" title="${b.nome}">📘 ${b.nome}</div>
                    ${subtitulo ? `<div class="dificuldade-materia">${subtitulo}</div>` : ''}
                    <div class="dificuldade-barra-fundo">
                        <div class="dificuldade-barra" style="width:${perc}%"></div>
                    </div>
                </div>
                <div class="dificuldade-taxa">${perc}% erro</div>
            </div>
        `;
    }).join('');
}

// ==================================================================
// MAPA DE DIFICULDADES DAS QUESTÕES (banco de questões, por súmula)
// ==================================================================
async function renderizarMapaDificuldadesQuestoes() {
    const container = document.getElementById('mapa-dificuldades-questoes');
    if (!container) return;
    let lista = [];
    try {
        const res = await fetch('/api/questoes/dificuldades');
        lista = await res.json();
    } catch (err) {
        console.error('Erro ao carregar mapa de dificuldades das questões:', err);
    }
    if (!Array.isArray(lista) || lista.length === 0) {
        container.innerHTML = `<div class="lista-vazia">Responda pelo menos algumas questões na aba Questões pra ver esse mapa aqui.</div>`;
        return;
    }
    container.innerHTML = lista.map(x => {
        const perc = Math.round(x.taxaErro * 100);
        return `
            <div class="dificuldade-linha">
                <div class="dificuldade-nomes">
                    <div class="dificuldade-topico">📝 ${escaparHtml(x.rotulo)}</div>
                    <div class="dificuldade-materia">${escaparHtml(x.subrotulo)} · ${escaparHtml(x.erros)} erro(s) em ${escaparHtml(x.tentativas)} respostas</div>
                    <div class="dificuldade-barra-fundo">
                        <div class="dificuldade-barra" style="width:${perc}%"></div>
                    </div>
                </div>
                <div class="dificuldade-taxa">${perc}% erro</div>
            </div>
        `;
    }).join('');
}

// ==================================================================
// MAPA DE DIFICULDADES (tópicos com maior taxa de erro em questões)
// ==================================================================
// As sessões guardam acertos/erros por SESSÃO, não por tópico individual
// (uma sessão pode cobrir vários tópicos de uma vez). Pra estimar a
// dificuldade por tópico, distribuímos o resultado da sessão igualmente
// entre os tópicos que ela tocou — a mesma lógica já usada para dividir
// o tempo estudado entre matérias (distribuirSegundosPorMateria).
function renderizarMapaDificuldades() {
    const container = document.getElementById('mapa-dificuldades');
    if (!container) return;

    const porTopico = {}; // topicoId -> { materia, topico, acertos, erros }

    sessoesCache.forEach(s => {
        if (s.acertos === null || s.acertos === undefined) return; // sessão sem desempenho em questões
        if (s.tipoEstudoNome === 'Jogo') return; // jogo não é questão de estudo marcada por você
        const topicos = s.topicos || [];
        if (topicos.length === 0) return; // sem tópico vinculado, não dá pra atribuir

        const acertosParte = s.acertos / topicos.length;
        const errosParte = (s.erros || 0) / topicos.length;

        topicos.forEach(t => {
            if (!porTopico[t.topicoId]) {
                porTopico[t.topicoId] = { materia: t.materia, topico: t.topico, acertos: 0, erros: 0 };
            }
            porTopico[t.topicoId].acertos += acertosParte;
            porTopico[t.topicoId].erros += errosParte;
        });
    });

    const lista = Object.values(porTopico)
        .map(t => ({ ...t, total: t.acertos + t.erros, taxaErro: (t.acertos + t.erros) > 0 ? t.erros / (t.acertos + t.erros) : 0 }))
        .filter(t => t.total >= 1) // pelo menos 1 questão registrada (mesmo que fracionada entre tópicos)
        .sort((a, b) => b.taxaErro - a.taxaErro || b.total - a.total)
        .slice(0, 8);

    if (lista.length === 0) {
        container.innerHTML = `<div class="lista-vazia">Registre sessões com acertos/erros vinculadas a tópicos para ver seu mapa de dificuldades aqui.</div>`;
        return;
    }

    container.innerHTML = lista.map(t => {
        const perc = Math.round(t.taxaErro * 100);
        return `
            <div class="dificuldade-linha">
                <div class="dificuldade-nomes">
                    <div class="dificuldade-topico" title="${t.topico}">${t.topico}</div>
                    <div class="dificuldade-materia">${t.materia}</div>
                    <div class="dificuldade-barra-fundo">
                        <div class="dificuldade-barra" style="width:${perc}%"></div>
                    </div>
                </div>
                <div class="dificuldade-taxa">${perc}% erro</div>
            </div>
        `;
    }).join('');
}

// ==================================================================
// CONQUISTAS / MEDALHAS
// ==================================================================
// Calculadas a partir de dados que já temos (streak, sessões, horas
// estudadas, progresso do edital) — nada fica salvo à parte, o "desbloqueio"
// é sempre recalculado com base no histórico real.

const DEFINICOES_CONQUISTAS = [
    { id: 'streak-1', emoji: '🔥', nome: 'Primeira Chama', desc: '1 dia seguido estudando', meta: s => s.streak >= 1 },
    { id: 'streak-7', emoji: '🔥', nome: 'Uma Semana Direto', desc: '7 dias seguidos estudando', meta: s => s.streak >= 7 },
    { id: 'streak-30', emoji: '🔥', nome: 'Um Mês de Fogo', desc: '30 dias seguidos estudando', meta: s => s.streak >= 30 },
    { id: 'sessao-1', emoji: '📚', nome: 'Primeira Sessão', desc: 'Registrou a 1ª sessão de estudo', meta: s => s.totalSessoes >= 1 },
    { id: 'sessao-50', emoji: '📚', nome: '50 Sessões', desc: '50 sessões de estudo registradas', meta: s => s.totalSessoes >= 50 },
    { id: 'sessao-100', emoji: '📚', nome: '100 Sessões', desc: '100 sessões de estudo registradas', meta: s => s.totalSessoes >= 100 },
    { id: 'horas-10', emoji: '⏱️', nome: '10 Horas Estudadas', desc: '10h de estudo acumuladas', meta: s => s.totalHoras >= 10 },
    { id: 'horas-50', emoji: '⏱️', nome: '50 Horas Estudadas', desc: '50h de estudo acumuladas', meta: s => s.totalHoras >= 50 },
    { id: 'horas-100', emoji: '⏱️', nome: '100 Horas Estudadas', desc: '100h de estudo acumuladas', meta: s => s.totalHoras >= 100 },
    { id: 'edital-10', emoji: '✅', nome: '10% do Edital', desc: 'Primeiros 10% do plano atual concluídos', meta: s => s.percEdital >= 10 },
    { id: 'edital-25', emoji: '✅', nome: '25% do Edital', desc: '1/4 do plano atual concluído', meta: s => s.percEdital >= 25 },
    { id: 'edital-50', emoji: '✅', nome: '50% do Edital', desc: 'Metade do plano atual concluído', meta: s => s.percEdital >= 50 },
    { id: 'edital-75', emoji: '✅', nome: '75% do Edital', desc: '3/4 do plano atual concluído', meta: s => s.percEdital >= 75 },
    { id: 'edital-100', emoji: '🏆', nome: '100% do Edital', desc: 'Plano atual 100% concluído', meta: s => s.percEdital >= 100 }
];

function calcularEstatisticasConquistas() {
    const totalSegundos = sessoesTodasCache.reduce((soma, s) => soma + (s.duracaoSegundos || 0), 0);
    const streakEl = document.getElementById('streak-numero');
    const streak = streakEl ? parseInt(streakEl.textContent) || 0 : 0;

    let totalItens = 0;
    let concluidos = 0;
    itensAtuais.forEach(item => {
        const { total, concluidos: c } = contarProgressoItem(item);
        totalItens += total;
        concluidos += c;
    });
    const percEdital = totalItens > 0 ? (concluidos / totalItens) * 100 : 0;

    return {
        streak,
        totalSessoes: sessoesTodasCache.length,
        totalHoras: totalSegundos / 3600,
        percEdital
    };
}

// No Resumo mostramos só as conquistas já desbloqueadas (lista compacta) —
// a lista completa (desbloqueadas + bloqueadas) fica na aba "Conquistas".
function renderizarConquistas() {
    const container = document.getElementById('conquistas-grid');
    if (!container) return;

    const stats = calcularEstatisticasConquistas();
    const desbloqueadas = DEFINICOES_CONQUISTAS.filter(c => c.meta(stats));

    if (desbloqueadas.length === 0) {
        container.innerHTML = `<div class="conquistas-vazio">Ainda sem conquistas desbloqueadas — continue estudando! Veja todos os marcos em <button type="button" class="link-botao" onclick="trocarView('conquistas')">🏅 Conquistas</button>.</div>`;
        return;
    }

    container.innerHTML = desbloqueadas.map(c => `
        <div class="conquista-card conquistada" title="${c.desc}">
            <span class="conquista-emoji">${c.emoji}</span>
            <div class="conquista-nome">${c.nome}</div>
            <div class="conquista-desc">${c.desc}</div>
        </div>
    `).join('');
}

// Aba "Conquistas": TODAS as medalhas (desbloqueadas e bloqueadas), com
// contador e botão de compartilhar (Instagram Stories) nas já conquistadas.
function renderizarConquistasCompleto() {
    const container = document.getElementById('conquistas-grid-completo');
    if (!container) return;

    const stats = calcularEstatisticasConquistas();
    const desbloqueadas = DEFINICOES_CONQUISTAS.filter(c => c.meta(stats)).length;

    const contador = document.getElementById('conquistas-contador');
    if (contador) contador.textContent = `${desbloqueadas}/${DEFINICOES_CONQUISTAS.length} desbloqueadas`;

    container.innerHTML = DEFINICOES_CONQUISTAS.map(c => {
        const conquistada = c.meta(stats);
        return `
            <div class="conquista-card ${conquistada ? 'conquistada' : 'bloqueada'}" title="${c.desc}">
                <span class="conquista-emoji">${conquistada ? c.emoji : '🔒'}</span>
                <div class="conquista-nome">${c.nome}</div>
                <div class="conquista-desc">${c.desc}</div>
                ${conquistada ? `<button type="button" class="conquista-compartilhar" onclick="compartilharConquista('${c.id}', this)">📤 Compartilhar</button>` : ''}
            </div>
        `;
    }).join('');
}

async function abrirConquistas() {
    // Garante que sessoesTodasCache está atualizado mesmo se a pessoa abrir
    // essa aba sem antes passar pelo Resumo nessa sessão.
    await atualizarStreak();
    renderizarConquistasCompleto();
}

// ==================================================================
// COMPARTILHAR CONQUISTA — gera uma imagem no formato Instagram Stories
// (1080x1920) com a medalha, pra ajudar a divulgar o app.
// ==================================================================

// Quebra um texto em várias linhas dentro de uma largura máxima no canvas,
// centralizado horizontalmente em x, a partir de y (linha a linha).
function quebrarTextoCanvas(ctx, texto, x, y, larguraMax, alturaLinha, fonte, cor) {
    ctx.font = fonte;
    ctx.fillStyle = cor;
    ctx.textAlign = 'center';
    const palavras = texto.split(' ');
    const linhas = [];
    let linhaAtual = '';
    palavras.forEach(palavra => {
        const tentativa = linhaAtual ? `${linhaAtual} ${palavra}` : palavra;
        if (ctx.measureText(tentativa).width > larguraMax && linhaAtual) {
            linhas.push(linhaAtual);
            linhaAtual = palavra;
        } else {
            linhaAtual = tentativa;
        }
    });
    if (linhaAtual) linhas.push(linhaAtual);

    const yInicial = y - ((linhas.length - 1) * alturaLinha) / 2;
    linhas.forEach((linha, i) => ctx.fillText(linha, x, yInicial + i * alturaLinha));
}

async function compartilharConquista(id, botaoEl) {
    const def = DEFINICOES_CONQUISTAS.find(c => c.id === id);
    if (!def) return;
    const stats = calcularEstatisticasConquistas();
    if (!def.meta(stats)) return; // só compartilha o que já foi conquistado

    const textoOriginal = botaoEl ? botaoEl.textContent : '';
    if (botaoEl) { botaoEl.textContent = 'Gerando...'; botaoEl.disabled = true; }

    try {
        const canvas = document.createElement('canvas');
        canvas.width = 1080;
        canvas.height = 1920;
        const ctx = canvas.getContext('2d');

        // Fundo: gradiente diagonal na identidade visual do app (azul → escuro),
        // sempre na mesma paleta de marca, independente do tema escolhido —
        // é uma imagem pra compartilhar fora do app.
        const fundo = ctx.createLinearGradient(0, 0, 1080, 1920);
        fundo.addColorStop(0, '#1d4ed8');
        fundo.addColorStop(0.55, '#3b82f6');
        fundo.addColorStop(1, '#0f172a');
        ctx.fillStyle = fundo;
        ctx.fillRect(0, 0, 1080, 1920);

        // Círculos decorativos translúcidos.
        ctx.globalAlpha = 0.08;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(120, 220, 260, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(980, 1700, 340, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;

        // Selo dourado com o emoji da conquista.
        ctx.save();
        ctx.beginPath();
        ctx.arc(540, 760, 220, 0, Math.PI * 2);
        const selo = ctx.createLinearGradient(320, 540, 760, 980);
        selo.addColorStop(0, '#f6d365');
        selo.addColorStop(1, '#c9962b');
        ctx.fillStyle = selo;
        ctx.fill();
        ctx.lineWidth = 10;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.restore();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '190px "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
        ctx.fillText(def.emoji, 540, 775);
        ctx.textBaseline = 'alphabetic';

        ctx.font = '700 34px Inter, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillText('CONQUISTA DESBLOQUEADA', 540, 1060);

        quebrarTextoCanvas(ctx, def.nome, 540, 1150, 900, 80, '800 76px Inter, sans-serif', '#ffffff');
        quebrarTextoCanvas(ctx, def.desc, 540, 1330, 820, 54, '400 40px Inter, sans-serif', 'rgba(255,255,255,0.85)');

        ctx.font = '700 46px Inter, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText('Direto à Posse', 540, 1780);
        ctx.font = '400 30px Inter, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillText('Rumo à aprovação 🎯', 540, 1830);

        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        const nomeArquivo = `conquista-${def.id}.png`;

        // No celular, tenta abrir a folha de compartilhamento nativa do
        // sistema (Web Share API) — é ali que o Instagram Stories aparece
        // como opção, junto com WhatsApp e outros apps. Não existe uma forma
        // confiável de pular essa folha e abrir direto no Stories a partir
        // de um site (isso só é possível para apps nativos registrados no
        // Meta for Developers). Em navegadores/computadores sem suporte,
        // cai no comportamento antigo de baixar a imagem.
        const arquivo = new File([blob], nomeArquivo, { type: 'image/png' });
        const podeCompartilhar = navigator.canShare && navigator.canShare({ files: [arquivo] });

        if (podeCompartilhar) {
            try {
                await navigator.share({
                    files: [arquivo],
                    title: def.nome,
                    text: `Desbloqueei a conquista "${def.nome}" no Direto à Posse! 🎯`
                });
            } catch (err) {
                // AbortError = a pessoa cancelou a folha de compartilhamento
                // de propósito — não é um erro de verdade, não faz nada.
                if (err && err.name !== 'AbortError') {
                    console.error('Erro ao compartilhar conquista:', err);
                }
            }
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = nomeArquivo;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
        }
    } catch (err) {
        console.error('Erro ao gerar imagem da conquista:', err);
    } finally {
        if (botaoEl) { botaoEl.textContent = textoOriginal; botaoEl.disabled = false; }
    }
}

function renderizarDashboardResumo() {
    const grid = document.getElementById('dashboard-grid');
    if (!grid) return;

    let totalSegundos = 0;
    let totalPaginas = 0;
    let totalSegundosLeitura = 0;
    let totalPaginasLeitura = 0;
    let totalQuestoes = 0;
    let totalAcertos = 0;
    let totalQuestoesJogo = 0;
    let totalAcertosJogo = 0;
    const diasComEstudo = new Set();
    const hojeISO = formatarDataISO(new Date());
    let totalSegundosHoje = 0;

    sessoesCache.forEach(s => {
        totalSegundos += s.duracaoSegundos;
        if (s.duracaoSegundos > 0) diasComEstudo.add(formatarDataISO(new Date(s.fim)));
        if (formatarDataISO(new Date(s.fim)) === hojeISO) totalSegundosHoje += s.duracaoSegundos;

        if (s.paginasLidas !== null && s.paginasLidas !== undefined) {
            totalPaginas += s.paginasLidas;
            totalSegundosLeitura += s.duracaoSegundos;
            totalPaginasLeitura += s.paginasLidas;
        }
        if (s.acertos !== null && s.acertos !== undefined) {
            // Sessões do tipo "Jogo" ficam de fora de "Questões resolvidas" —
            // têm seu próprio card ("Jogos resolvidos"), separado dos
            // exercícios/simulados de estudo de verdade.
            if (s.tipoEstudoNome === 'Jogo') {
                totalQuestoesJogo += s.acertos + (s.erros || 0);
                totalAcertosJogo += s.acertos;
            } else {
                totalQuestoes += s.acertos + (s.erros || 0);
                totalAcertos += s.acertos;
            }
        }
    });

    const mediaSegundosPorDia = diasComEstudo.size > 0 ? totalSegundos / diasComEstudo.size : 0;
    const ritmoLeitura = totalPaginasLeitura > 0 ? totalSegundosLeitura / totalPaginasLeitura : null;
    const percAcerto = totalQuestoes > 0 ? Math.round((totalAcertos / totalQuestoes) * 100) : null;
    const percAcertoJogo = totalQuestoesJogo > 0 ? Math.round((totalAcertosJogo / totalQuestoesJogo) * 100) : null;

    grid.innerHTML = `
        <div class="stat-card stat-card-destaque">
            <span class="stat-card-label">⏱ Estudado hoje</span>
            <span class="stat-card-valor">${formatarDuracaoCurta(totalSegundosHoje)}</span>
        </div>
        <div class="stat-card">
            <span class="stat-card-label">Horas estudadas</span>
            <span class="stat-card-valor">${formatarDuracaoCurta(totalSegundos)}</span>
        </div>
        <div class="stat-card">
            <span class="stat-card-label">Média por dia</span>
            <span class="stat-card-valor">${formatarDuracaoCurta(mediaSegundosPorDia)}</span>
        </div>
        <div class="stat-card">
            <span class="stat-card-label">Páginas lidas</span>
            <span class="stat-card-valor">${totalPaginas}</span>
        </div>
        <div class="stat-card">
            <span class="stat-card-label">Questões resolvidas</span>
            <span class="stat-card-valor">${totalQuestoes}</span>
            ${percAcerto !== null ? `<span class="stat-card-extra">${percAcerto}% de acerto</span>` : ''}
        </div>
        ${totalQuestoesJogo > 0 ? `
        <div class="stat-card">
            <span class="stat-card-label">🎮 Jogos resolvidos</span>
            <span class="stat-card-valor">${totalQuestoesJogo}</span>
            ${percAcertoJogo !== null ? `<span class="stat-card-extra">${percAcertoJogo}% de acerto</span>` : ''}
        </div>` : ''}
    `;
}

// Constrói os últimos 30 dias (do mais antigo ao mais recente) e o total de
// segundos estudados em cada um, a partir das sessões do plano atual.
function construirUltimosTrintaDias(qtd = 30) {
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);

    const dias = [];
    for (let i = qtd - 1; i >= 0; i--) {
        const d = new Date(hoje.getTime() - i * 24 * 60 * 60 * 1000);
        dias.push({ data: d, iso: formatarDataISO(d), segundos: 0 });
    }

    const porDia = {};
    sessoesCache.forEach(s => {
        const iso = formatarDataISO(new Date(s.fim));
        porDia[iso] = (porDia[iso] || 0) + s.duracaoSegundos;
    });
    dias.forEach(dia => { dia.segundos = porDia[dia.iso] || 0; });

    return dias;
}

function renderizarGraficoTrintaDias() {
    const container = document.getElementById('chart-30-dias');
    const containerFoguinhos = document.getElementById('chart-30-dias-flames');
    if (!container) return;

    // Período escolhido no Resumo (7 dias por padrão, ou 30)
    const dias = construirUltimosTrintaDias(resumoPeriodoDias);
    const tituloEl = document.getElementById('resumo-grafico-titulo');
    if (tituloEl) tituloEl.textContent = `Últimos ${resumoPeriodoDias} dias`;
    document.querySelectorAll('#resumo-periodo .escopo-pill').forEach(b => {
        b.classList.toggle('ativo', Number(b.dataset.dias) === resumoPeriodoDias);
    });
    container.classList.toggle('chart-bars-7', resumoPeriodoDias === 7);
    if (containerFoguinhos) containerFoguinhos.classList.toggle('chart-flames-7', resumoPeriodoDias === 7);
    const maxSegundos = Math.max(...dias.map(d => d.segundos), 1);
    const hojeIso = formatarDataISO(new Date());

    container.innerHTML = dias.map(dia => {
        const alturaPerc = dia.segundos > 0 ? Math.max(6, Math.round((dia.segundos / maxSegundos) * 100)) : 2;
        const label = dia.data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
        const horasTexto = dia.segundos > 0 ? formatarDuracaoCurta(dia.segundos) : 'sem estudo';
        return `
            <div class="chart-bar-wrap" title="${label} — ${horasTexto}">
                <div class="chart-bar ${dia.iso === hojeIso ? 'chart-bar-hoje' : ''}" style="height:${alturaPerc}%"></div>
            </div>
        `;
    }).join('');

    // Foguinhos de ofensiva alinhados no "eixo x", um por dia: aceso nos dias
    // estudados, apagado nos dias sem sessão registrada.
    if (containerFoguinhos) {
        containerFoguinhos.innerHTML = dias.map(dia => {
            const label = dia.data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
            return `
                <div class="chart-flame-wrap" title="${label}${dia.segundos > 0 ? ' — estudado' : ''}">
                    <span class="chart-flame ${dia.segundos > 0 ? 'chart-flame-ativo' : ''}">🔥</span>
                    ${resumoPeriodoDias === 7 ? `<span class="chart-dia-sem">${dia.data.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')}</span>` : ''}
                </div>
            `;
        }).join('');
    }
}

// Gráfico de barras empilhadas: tempo estudado por dia, dividido por matéria
// (mesmas cores usadas nos indicadores "Tempo por matéria" abaixo).
function renderizarGraficoMateriasEmpilhado() {
    const container = document.getElementById('chart-materias-30-dias');
    if (!container) return;

    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);

    const dias = [];
    for (let i = 29; i >= 0; i--) {
        const d = new Date(hoje.getTime() - i * 24 * 60 * 60 * 1000);
        dias.push({ data: d, iso: formatarDataISO(d), porMateria: {}, total: 0 });
    }
    const porDiaIndex = {};
    dias.forEach(d => { porDiaIndex[d.iso] = d; });

    const materiasVistas = new Set();
    let temSemMateria = false;

    sessoesCache.forEach(s => {
        const iso = formatarDataISO(new Date(s.fim));
        const dia = porDiaIndex[iso];
        if (!dia) return;

        const partes = distribuirSegundosPorMateria(s);
        const materias = Object.keys(partes);
        if (materias.length === 0) {
            dia.porMateria['__sem_materia__'] = (dia.porMateria['__sem_materia__'] || 0) + s.duracaoSegundos;
            temSemMateria = true;
        } else {
            materias.forEach(m => {
                dia.porMateria[m] = (dia.porMateria[m] || 0) + partes[m];
                materiasVistas.add(m);
            });
        }
        dia.total += s.duracaoSegundos;
    });

    const maxTotal = Math.max(...dias.map(d => d.total), 1);
    const hojeIso = formatarDataISO(hoje);
    const ordemMaterias = Array.from(materiasVistas).sort();

    container.innerHTML = dias.map(dia => {
        const alturaBarraPerc = dia.total > 0 ? Math.max(6, Math.round((dia.total / maxTotal) * 100)) : 2;
        const label = dia.data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
        const totalTexto = dia.total > 0 ? formatarDuracaoCurta(dia.total) : 'sem estudo';

        let segmentos = '';
        if (dia.total > 0) {
            const entradas = [...ordemMaterias, '__sem_materia__'].filter(m => dia.porMateria[m] > 0);
            segmentos = entradas.map(materia => {
                const seg = dia.porMateria[materia];
                const percSegmento = Math.round((seg / dia.total) * 1000) / 10;
                const cor = materia === '__sem_materia__' ? '#cbd5e1' : corDaMateria(materia);
                const nomeLabel = materia === '__sem_materia__' ? 'Sem matéria vinculada' : materia;
                return `<div class="chart-stack-seg" style="height:${percSegmento}%; background:${cor}" title="${nomeLabel}: ${formatarDuracaoCurta(seg)}"></div>`;
            }).join('');
        }

        return `
            <div class="chart-bar-wrap" title="${label} — ${totalTexto}">
                <div class="chart-stack ${dia.iso === hojeIso ? 'chart-stack-hoje' : ''}" style="height:${alturaBarraPerc}%">${segmentos}</div>
            </div>
        `;
    }).join('');

    const legenda = document.getElementById('legenda-materias-dia');
    if (legenda) {
        const itensLegenda = ordemMaterias.map(m => ({ nome: m, cor: corDaMateria(m) }));
        if (temSemMateria) itensLegenda.push({ nome: 'Sem matéria vinculada', cor: '#cbd5e1' });
        legenda.innerHTML = itensLegenda.length === 0
            ? `<span class="chart-legenda-vazia">Sem sessões com matéria nos últimos 30 dias.</span>`
            : itensLegenda.map(it => `
                <span class="chart-legenda-item">
                    <span class="chart-legenda-cor" style="background:${it.cor}"></span>${it.nome}
                </span>
            `).join('');
    }
}

// Gráfico de barras empilhadas: tempo estudado por dia, dividido por tipo de
// estudo (Simulado, Leitura, Exercício...). Cada tipo tem uma cor estável.
function renderizarGraficoTiposEmpilhado() {
    const container = document.getElementById('chart-tipos-30-dias');
    if (!container) return;

    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);

    const dias = [];
    for (let i = 29; i >= 0; i--) {
        const d = new Date(hoje.getTime() - i * 24 * 60 * 60 * 1000);
        dias.push({ data: d, iso: formatarDataISO(d), porTipo: {}, total: 0 });
    }
    const porDiaIndex = {};
    dias.forEach(d => { porDiaIndex[d.iso] = d; });

    const tiposVistos = new Set();

    sessoesCache.forEach(s => {
        const iso = formatarDataISO(new Date(s.fim));
        const dia = porDiaIndex[iso];
        if (!dia) return;

        const nomeTipo = s.tipoEstudoNome || 'Outro';
        dia.porTipo[nomeTipo] = (dia.porTipo[nomeTipo] || 0) + s.duracaoSegundos;
        dia.total += s.duracaoSegundos;
        tiposVistos.add(nomeTipo);
    });

    const maxTotal = Math.max(...dias.map(d => d.total), 1);
    const hojeIso = formatarDataISO(hoje);
    const ordemTipos = Array.from(tiposVistos).sort();

    container.innerHTML = dias.map(dia => {
        const alturaBarraPerc = dia.total > 0 ? Math.max(6, Math.round((dia.total / maxTotal) * 100)) : 2;
        const label = dia.data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
        const totalTexto = dia.total > 0 ? formatarDuracaoCurta(dia.total) : 'sem estudo';

        let segmentos = '';
        if (dia.total > 0) {
            segmentos = ordemTipos.filter(t => dia.porTipo[t] > 0).map(tipo => {
                const seg = dia.porTipo[tipo];
                const percSegmento = Math.round((seg / dia.total) * 1000) / 10;
                const cor = corDoTipo(tipo);
                return `<div class="chart-stack-seg" style="height:${percSegmento}%; background:${cor}" title="${tipo}: ${formatarDuracaoCurta(seg)}"></div>`;
            }).join('');
        }

        return `
            <div class="chart-bar-wrap" title="${label} — ${totalTexto}">
                <div class="chart-stack ${dia.iso === hojeIso ? 'chart-stack-hoje' : ''}" style="height:${alturaBarraPerc}%">${segmentos}</div>
            </div>
        `;
    }).join('');

    const legenda = document.getElementById('legenda-tipos-dia');
    if (legenda) {
        legenda.innerHTML = ordemTipos.length === 0
            ? `<span class="chart-legenda-vazia">Sem sessões nos últimos 30 dias.</span>`
            : ordemTipos.map(t => `
                <span class="chart-legenda-item">
                    <span class="chart-legenda-cor" style="background:${corDoTipo(t)}"></span>${t}
                </span>
            `).join('');
    }
}

// Divide a duração de cada sessão igualmente entre os TÓPICOS que ela
// tocou (não só a matéria), para mostrar o tempo por tópico dentro de
// cada matéria no Resumo.
function construirSegundosPorTopico() {
    const segundos = {}; // topicoId -> segundos
    const info = {}; // topicoId -> { topico, materia }
    sessoesCache.forEach(s => {
        const topicos = s.topicos || [];
        const idsUnicos = Array.from(new Set(topicos.map(t => t.topicoId)));
        if (idsUnicos.length === 0) return;
        const partes = s.duracaoSegundos / idsUnicos.length;
        idsUnicos.forEach(id => {
            segundos[id] = (segundos[id] || 0) + partes;
            if (!info[id]) {
                const t = topicos.find(tp => tp.topicoId === id);
                info[id] = { topico: t.topico, materia: t.materia };
            }
        });
    });
    return { segundos, info };
}

// Lista os tópicos de uma matéria com o tempo de cada um, combinando os
// tópicos ainda cadastrados no edital com tópicos já removidos mas que
// têm sessões de estudo registradas (para não perder o histórico deles).
function obterTopicosDaMateriaParaIndicador(materia, mapaSegundos, infoTopico) {
    const vistos = new Set();
    const lista = [];
    itensAtuais.filter(i => i.materia === materia).forEach(i => {
        vistos.add(i._id);
        lista.push({ topico: i.topico, segundos: mapaSegundos[i._id] || 0 });
    });
    Object.keys(infoTopico).forEach(id => {
        if (vistos.has(id) || infoTopico[id].materia !== materia) return;
        lista.push({ topico: `${infoTopico[id].topico} (removido do edital)`, segundos: mapaSegundos[id] || 0 });
    });
    return lista.sort((a, b) => b.segundos - a.segundos);
}

// Matérias com o detalhamento por tópico expandido no momento (estado só de tela)
let materiasExpandidasIndicador = new Set();

function alternarIndicadorMateria(materia) {
    if (materiasExpandidasIndicador.has(materia)) materiasExpandidasIndicador.delete(materia);
    else materiasExpandidasIndicador.add(materia);
    renderizarIndicadoresMaterias();
}

function renderizarIndicadoresMaterias() {
    const container = document.getElementById('materias-indicadores');
    if (!container) return;

    const segundosPorMateria = {};
    let semMateriaSegundos = 0;
    sessoesCache.forEach(s => {
        const partes = distribuirSegundosPorMateria(s);
        const materiasDaSessao = Object.keys(partes);
        if (materiasDaSessao.length === 0) {
            semMateriaSegundos += s.duracaoSegundos;
        } else {
            materiasDaSessao.forEach(m => {
                segundosPorMateria[m] = (segundosPorMateria[m] || 0) + partes[m];
            });
        }
    });

    // Garante que matérias do edital sem tempo registrado ainda apareçam na lista
    const materiasEdital = new Set(itensAtuais.map(i => i.materia));
    materiasEdital.forEach(m => { if (!(m in segundosPorMateria)) segundosPorMateria[m] = 0; });

    const materiasOrdenadas = Object.entries(segundosPorMateria).sort((a, b) => b[1] - a[1]);
    if (semMateriaSegundos > 0) materiasOrdenadas.push(['__sem_materia__', semMateriaSegundos]);

    if (materiasOrdenadas.length === 0) {
        container.innerHTML = `<div class="lista-vazia">Cadastre matérias no Edital para ver os indicadores aqui.</div>`;
        return;
    }

    const maxSegundos = Math.max(...materiasOrdenadas.map(([, s]) => s), 1);
    const { segundos: segundosPorTopico, info: infoTopico } = construirSegundosPorTopico();

    container.innerHTML = materiasOrdenadas.map(([materia, segundos]) => {
        const isSemMateria = materia === '__sem_materia__';
        const nomeExibido = isSemMateria ? 'Sem matéria vinculada' : materia;
        const cor = isSemMateria ? '#cbd5e1' : corDaMateria(materia);
        const perc = Math.round((segundos / maxSegundos) * 100);
        const materiaEscapada = escaparParaOnclick(materia);
        const expandida = !isSemMateria && materiasExpandidasIndicador.has(materia);
        const topicosDaMateria = expandida ? obterTopicosDaMateriaParaIndicador(materia, segundosPorTopico, infoTopico) : [];
        const maxSegundosTopico = Math.max(...topicosDaMateria.map(t => t.segundos), 1);

        if (isSemMateria) {
            return `
                <div class="materia-indicador">
                    <div class="materia-cor-swatch" style="background:${cor}" title="${nomeExibido}"></div>
                    <div class="materia-indicador-corpo">
                        <div class="materia-indicador-topo">
                            <span class="materia-indicador-nome">${nomeExibido}</span>
                            <span class="materia-indicador-tempo">${segundos > 0 ? formatarDuracaoCurta(segundos) : '—'}</span>
                        </div>
                        <div class="materia-indicador-barra-fundo">
                            <div class="materia-indicador-barra" style="width:${perc}%; background:${cor}"></div>
                        </div>
                    </div>
                </div>
            `;
        }

        return `
            <div class="materia-indicador">
                <button type="button" class="materia-cor-swatch" style="background:${cor}"
                    onclick="abrirSeletorCorMateria('${materiaEscapada}')" title="Trocar cor de ${escaparHtml(materia)}"></button>
                <div class="materia-indicador-corpo" onclick="alternarIndicadorMateria('${materiaEscapada}')" style="cursor:pointer;">
                    <div class="materia-indicador-topo">
                        <span class="materia-indicador-nome">
                            <span class="materia-indicador-seta">${expandida ? '▾' : '▸'}</span> ${escaparHtml(materia)}
                        </span>
                        <span class="materia-indicador-tempo">${segundos > 0 ? formatarDuracaoCurta(segundos) : '—'}</span>
                    </div>
                    <div class="materia-indicador-barra-fundo">
                        <div class="materia-indicador-barra" style="width:${perc}%; background:${cor}"></div>
                    </div>
                </div>
                ${expandida ? `
                    <div class="materia-indicador-topicos">
                        ${topicosDaMateria.length === 0 ? '<div class="lista-vazia-topicos">Nenhum tópico cadastrado nesta matéria.</div>' : topicosDaMateria.map(t => `
                            <div class="topico-indicador-linha">
                                <span class="topico-indicador-nome">${t.topico}</span>
                                <div class="topico-indicador-barra-fundo">
                                    <div class="topico-indicador-barra" style="width:${Math.round((t.segundos / maxSegundosTopico) * 100)}%; background:${cor}"></div>
                                </div>
                                <span class="topico-indicador-tempo">${t.segundos > 0 ? formatarDuracaoCurta(t.segundos) : '—'}</span>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}
            </div>
        `;
    }).join('');
}

// --- Ofensiva (dias seguidos estudando, estilo Duolingo) ---
// Considera sessões de TODOS os planos: o hábito de estudar vale independente
// de qual meta (TRT, ENAM...) está sendo trabalhada no dia.

async function atualizarStreak() {
    try {
        const res = await fetch('/api/sessoes?limite=3000');
        sessoesTodasCache = await res.json();
    } catch (err) {
        console.error("Erro ao carregar sessões para a ofensiva:", err);
        sessoesTodasCache = [];
    }

    const datasEstudadas = new Set(
        sessoesTodasCache.filter(s => s.duracaoSegundos > 0).map(s => formatarDataISO(new Date(s.fim)))
    );
    const streak = calcularStreakAtual(datasEstudadas);

    const numeroEl = document.getElementById('streak-numero');
    const badgeEl = document.getElementById('streak-badge');
    if (numeroEl) numeroEl.textContent = streak;
    if (badgeEl) badgeEl.classList.toggle('streak-ativa', streak > 0);
}

function calcularStreakAtual(datasEstudadas) {
    let streak = 0;
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);

    // Se ainda não estudou hoje, a ofensiva continua valendo pelo que foi
    // feito até ontem (só "quebra" se um dia inteiro passar sem estudo).
    if (!datasEstudadas.has(formatarDataISO(cursor))) {
        cursor.setDate(cursor.getDate() - 1);
    }
    while (datasEstudadas.has(formatarDataISO(cursor))) {
        streak++;
        cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
}

document.addEventListener('DOMContentLoaded', iniciarApp);
