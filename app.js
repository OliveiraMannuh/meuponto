'use strict';

/*
 * Meu Ponto — registro pessoal de ponto.
 * Interface e regras de cálculo. Login e gravação na nuvem ficam em auth.js.
 */

const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const ORDEM_DIAS = [1, 2, 3, 4, 5, 6, 0];
const TIPOS = { falta: 'Falta', atestado: 'Atestado médico', folga: 'Folga / feriado' };
const MAX_REGISTRO = 24 * 60;

/* ============================== Datas ============================== */

const pad = n => String(n).padStart(2, '0');
const dataISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dataHoraLocal = d => `${dataISO(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const mesISO = d => dataISO(d).slice(0, 7);

function lerData(s) {
  const [a, m, d] = s.split('-').map(Number);
  return new Date(a, m - 1, d);
}

function lerDataHora(s) {
  const [data, hora] = s.split('T');
  const [a, m, d] = data.split('-').map(Number);
  const [h, mi] = hora.split(':').map(Number);
  return new Date(a, m - 1, d, h, mi);
}

const minutosDoDia = hhmm => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const diffMin = (inicio, fim) => Math.round((lerDataHora(fim) - lerDataHora(inicio)) / 60000);
const horaDe = s => s.slice(11, 16);

function fmtData(s) {
  const d = lerData(s);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}
const fmtDataHora = s => `${fmtData(s.slice(0, 10))} ${horaDe(s)}`;
const fmtIso = iso => (iso ? new Date(iso).toLocaleString('pt-BR') : '—');

function fmtDuracao(min, comSinal = false) {
  const abs = Math.abs(min);
  const texto = `${Math.floor(abs / 60)}h${pad(abs % 60)}`;
  if (min < 0) return `−${texto}`;
  return comSinal && min > 0 ? `+${texto}` : texto;
}

function nomeMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  const s = new Date(a, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  return s[0].toUpperCase() + s.slice(1);
}

function diasDoMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  const total = new Date(a, m, 0).getDate();
  return Array.from({ length: total }, (_, i) => `${mes}-${pad(i + 1)}`);
}

/* ============================== Estado ============================== */

// Carga horária semanal inicial e a data em que passou a valer.
const CARGA_PADRAO = { desde: '2026-12-16', minutos: 42 * 60 };

function estadoPadrao() {
  return {
    config: {
      definida: false, inicio: '08:00', fim: '17:00',
      intervaloMinimo: 60, tolerancia: 10, dias: [1, 2, 3, 4, 5],
      // Históricos: cada item vale do "desde" até o próximo.
      cargas: [{ ...CARGA_PADRAO }],
      // Horário de almoço ("" nos dois = sem almoço). O primeiro item vale também para as datas anteriores.
      almocos: [{ desde: CARGA_PADRAO.desde, inicio: '12:00', fim: '13:00' }],
      // Lanche em minutos por turno. Antes do primeiro item não há lanche, para não mudar dias já fechados.
      lanches: [{ desde: CARGA_PADRAO.desde, manha: 15, tarde: 15, descontar: false }],
    },
    registros: [],
    ocorrencias: [],
    // Períodos de férias por ano de referência; o período real, quando informado, substitui o oficial nos cálculos.
    ferias: [],
  };
}

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
const RE_DATA_HORA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const RE_HORA = /^\d{2}:\d{2}$/;

// Aceita dados da nuvem ou de um backup, descartando o que estiver malformado.
function normalizar(bruto) {
  const padrao = estadoPadrao();
  const cfg = { ...padrao.config, ...(bruto && typeof bruto.config === 'object' ? bruto.config : {}) };
  if (!RE_HORA.test(cfg.inicio)) cfg.inicio = padrao.config.inicio;
  if (!RE_HORA.test(cfg.fim)) cfg.fim = padrao.config.fim;
  const horaOuVazio = h => h === '' || RE_HORA.test(h);
  // Lê dos dados recebidos, não de "cfg", que já foi mesclado com o padrão.
  const almocosSalvos = bruto?.config?.almocos;
  let almocos = (Array.isArray(almocosSalvos) ? almocosSalvos : []).filter(a =>
    a && RE_DATA.test(a.desde) && horaOuVazio(a.inicio) && horaOuVazio(a.fim));
  if (!almocos.length) {
    // Dados antigos guardavam um único horário em almocoInicio/almocoFim (vazio = sem almoço);
    // os ainda mais antigos (só com "intervalo" em minutos) recebem o horário padrão.
    const [p] = padrao.config.almocos;
    const inicio = horaOuVazio(cfg.almocoInicio ?? null) ? cfg.almocoInicio : p.inicio;
    const fim = horaOuVazio(cfg.almocoFim ?? null) ? cfg.almocoFim : p.fim;
    almocos = [{ desde: p.desde, inicio, fim }];
  }
  cfg.almocos = almocos.sort((a, b) => a.desde.localeCompare(b.desde));
  delete cfg.almocoInicio;
  delete cfg.almocoFim;
  delete cfg.intervalo;
  const minimo = Number(cfg.intervaloMinimo);
  cfg.intervaloMinimo = Number.isFinite(minimo) && minimo >= 0 ? minimo : padrao.config.intervaloMinimo;
  cfg.tolerancia = Math.max(0, Number(cfg.tolerancia) || 0);
  cfg.dias = Array.isArray(cfg.dias) ? cfg.dias.filter(d => Number.isInteger(d) && d >= 0 && d <= 6) : padrao.config.dias;
  const cargas = (Array.isArray(cfg.cargas) ? cfg.cargas : []).filter(c =>
    c && RE_DATA.test(c.desde) && Number.isInteger(c.minutos) && c.minutos > 0 && c.minutos <= 7 * 24 * 60);
  cfg.cargas = cargas.length ? cargas.sort((a, b) => a.desde.localeCompare(b.desde)) : padrao.config.cargas;
  const minutosLanche = n => Number.isInteger(n) && n >= 0 && n <= 120;
  const lanches = (Array.isArray(cfg.lanches) ? cfg.lanches : []).filter(l =>
    l && RE_DATA.test(l.desde) && minutosLanche(l.manha) && minutosLanche(l.tarde) && typeof l.descontar === 'boolean');
  cfg.lanches = lanches.length ? lanches.sort((a, b) => a.desde.localeCompare(b.desde)) : padrao.config.lanches;

  const registros = (Array.isArray(bruto?.registros) ? bruto.registros : []).filter(r =>
    r && typeof r.id === 'string' && RE_DATA_HORA.test(r.entrada) && (r.saida == null || RE_DATA_HORA.test(r.saida)));
  registros.forEach(r => { if (r.saida === undefined) r.saida = null; });

  const ocorrencias = (Array.isArray(bruto?.ocorrencias) ? bruto.ocorrencias : []).filter(o =>
    o && typeof o.id === 'string' && RE_DATA.test(o.data) && o.tipo in TIPOS);

  const periodoValido = (inicio, fim) => RE_DATA.test(inicio) && RE_DATA.test(fim) && inicio <= fim;
  const ferias = (Array.isArray(bruto?.ferias) ? bruto.ferias : []).filter(f =>
    f && typeof f.id === 'string' && Number.isInteger(f.ano) && Number.isInteger(f.dias) && f.dias > 0 &&
    periodoValido(f.oficialInicio, f.oficialFim) &&
    ((!f.realInicio && !f.realFim) || periodoValido(f.realInicio, f.realFim)));
  ferias.forEach(f => { f.realInicio ||= ''; f.realFim ||= ''; });

  return { config: cfg, registros, ocorrencias, ferias };
}

// A gravação é feita pela sessão autenticada (auth.js); sem login, nada é salvo.
function salvar() {
  if (!persistir) return;
  persistir(estado).catch(() => avisar('Não foi possível salvar na nuvem. Verifique sua conexão.', true));
}

const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

let estado = estadoPadrao();
let persistir = null;
let editandoId = null;
let editandoFeriasId = null;

/* ============================== Cálculos ============================== */

const temAlmoco = cfg => RE_HORA.test(cfg.almocoInicio) && RE_HORA.test(cfg.almocoFim) &&
  minutosDoDia(cfg.almocoFim) > minutosDoDia(cfg.almocoInicio);

const duracaoAlmoco = cfg => (temAlmoco(cfg) ? minutosDoDia(cfg.almocoFim) - minutosDoDia(cfg.almocoInicio) : 0);

// Minutos do período [inicio, fim) que caem na janela diária [horaIni, horaFim) de cada dia que ele toca.
function minutosNaJanela(inicio, fim, horaIni, horaFim) {
  let total = 0;
  const dia = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate());
  while (dia < fim) {
    const janelaIni = new Date(dia);
    janelaIni.setMinutes(minutosDoDia(horaIni));
    const janelaFim = new Date(dia);
    janelaFim.setMinutes(minutosDoDia(horaFim));
    total += Math.max(0, Math.min(fim, janelaFim) - Math.max(inicio, janelaIni));
    dia.setDate(dia.getDate() + 1);
  }
  return Math.round(total / 60000);
}

// Minutos do período [inicio, fim) que caem dentro do horário de almoço de cada dia que ele toca.
// "cfg" precisa trazer almocoInicio/almocoFim: use regrasDoDia() para o almoço vigente numa data.
const minutosNoAlmoco = (inicio, fim, cfg) =>
  (temAlmoco(cfg) ? minutosNaJanela(inicio, fim, cfg.almocoInicio, cfg.almocoFim) : 0);

// Turnos do lanche: a manhã vai até o início do almoço e a tarde começa no fim dele (sem almoço, ao meio-dia).
// "cfg" precisa trazer lancheManha/lancheTarde: use regrasDoDia() para o lanche vigente numa data.
function turnosLanche(cfg) {
  const [fimManha, inicioTarde] = temAlmoco(cfg) ? [cfg.almocoInicio, cfg.almocoFim] : ['12:00', '12:00'];
  return [
    { ini: '00:00', fim: fimManha, minutos: cfg.lancheManha || 0 },
    { ini: inicioTarde, fim: '24:00', minutos: cfg.lancheTarde || 0 },
  ];
}

// Lanche descontado de um período sem pausa batida: em cada turno, até a duração configurada.
function descontoLanche(inicio, fim, cfg) {
  if (!cfg.lancheDescontar) return 0;
  return turnosLanche(cfg).reduce((soma, t) =>
    soma + Math.min(t.minutos, minutosNaJanela(inicio, fim, t.ini, t.fim)), 0);
}

function jornadaPrevista(cfg) {
  const inicio = new Date(2000, 0, 3);
  inicio.setMinutes(minutosDoDia(cfg.inicio));
  const fim = new Date(2000, 0, 3);
  fim.setMinutes(minutosDoDia(cfg.fim));
  if (fim <= inicio) fim.setDate(fim.getDate() + 1); // turno que vira a noite
  return Math.max(0, Math.round((fim - inicio) / 60000) - minutosNoAlmoco(inicio, fim, cfg) - descontoLanche(inicio, fim, cfg));
}

// Item de um histórico (lista ordenada por "desde") vigente na data, ou null se for anterior ao primeiro.
function vigenteEm(lista, data) {
  let vigente = null;
  for (const item of lista) if (item.desde <= data) vigente = item;
  return vigente;
}

// Carga semanal vigente na data, ou null se a data for anterior à primeira carga cadastrada.
const cargaVigente = (data, cfg = estado.config) => vigenteEm(cfg.cargas, data);

// Horário de almoço vigente na data; o primeiro cadastrado vale também para as datas anteriores.
const almocoVigente = (data, cfg = estado.config) => vigenteEm(cfg.almocos, data) || cfg.almocos[0];

// Lanche vigente na data; antes do primeiro cadastrado não há lanche.
const SEM_LANCHE = { manha: 0, tarde: 0, descontar: false };
const lancheVigente = (data, cfg = estado.config) => vigenteEm(cfg.lanches, data) || SEM_LANCHE;

// Configuração com o almoço e o lanche vigentes na data, no formato usado pelos cálculos.
function regrasDoDia(data, cfg = estado.config) {
  const almoco = almocoVigente(data, cfg);
  const lanche = lancheVigente(data, cfg);
  return {
    ...cfg, almocoInicio: almoco.inicio, almocoFim: almoco.fim,
    lancheManha: lanche.manha, lancheTarde: lanche.tarde, lancheDescontar: lanche.descontar,
  };
}

// Grava um novo valor num histórico a partir de "desde". Os itens que começariam na mesma data
// ou depois são substituídos; os anteriores continuam valendo para os dias passados.
function comVigencia(lista, desde, valor, igual) {
  const atual = vigenteEm(lista, desde);
  if (atual && igual(atual) && !lista.some(item => item.desde > desde)) return lista;
  return [...lista.filter(item => item.desde < desde), { desde, ...valor }];
}

// Minutos esperados num dia útil: a carga semanal dividida pelos dias de trabalho.
// Antes da primeira carga cadastrada, vale a jornada calculada pelos horários.
function jornadaDoDia(data, cfg = regrasDoDia(data)) {
  const carga = cargaVigente(data, cfg);
  return carga && cfg.dias.length ? Math.round(carga.minutos / cfg.dias.length) : jornadaPrevista(cfg);
}

function registrosDoDia(data) {
  return estado.registros
    .filter(r => r.entrada.slice(0, 10) === data)
    .sort((a, b) => a.entrada.localeCompare(b.entrada));
}

const registroAberto = () => estado.registros.find(r => !r.saida) || null;

// Período que vale nos cálculos: o real, ou o oficial enquanto o real não for informado.
const periodoFerias = f => (f.realInicio ? { inicio: f.realInicio, fim: f.realFim } : { inicio: f.oficialInicio, fim: f.oficialFim });
const feriasNaData = data => estado.ferias.find(f => {
  const p = periodoFerias(f);
  return p.inicio <= data && data <= p.fim;
}) || null;
const diasCorridos = (inicio, fim) => Math.round((lerData(fim) - lerData(inicio)) / 86400000) + 1;
const somarDias = (data, n) => {
  const d = lerData(data);
  d.setDate(d.getDate() + n);
  return dataISO(d);
};

// Conferência das regras da CLT para as férias de um ano de referência.
function avisosFerias(ano) {
  const lista = estado.ferias.filter(f => f.ano === ano);
  const total = lista.reduce((soma, f) => soma + f.dias, 0);
  const avisos = [];
  if (total > 30) avisos.push(`Somam ${total} dias de gozo; o máximo é 30 (CLT, art. 130).`);
  if (lista.length > 3) avisos.push('A CLT permite dividir as férias em até 3 períodos (art. 134, §1º).');
  if (lista.length > 1) {
    if (!lista.some(f => f.dias >= 14)) avisos.push('Um dos períodos precisa ter ao menos 14 dias (art. 134, §1º).');
    if (lista.some(f => f.dias < 5)) avisos.push('Nenhum período pode ter menos de 5 dias (art. 134, §1º).');
  }
  return { total, avisos };
}

// Horas trabalhadas nos registros de um dia (ordenados), descontando almoço e lanche.
// Registros sem saída não contam como trabalho, mas a entrada deles fecha a pausa anterior.
function calcularTrabalho(registros, cfg) {
  const fechados = registros.filter(r => r.saida);

  // Almoço batido = pausa entre dois registros do dia que toca o horário de almoço.
  // Nesse caso vale o intervalo real; senão, desconta-se o horário de almoço configurado.
  const pausas = [];
  for (let i = 1; i < registros.length; i++) {
    const anterior = registros[i - 1];
    if (anterior.saida && anterior.saida < registros[i].entrada) pausas.push({ inicio: anterior.saida, fim: registros[i].entrada });
  }
  const ehAlmoco = p => minutosNoAlmoco(lerDataHora(p.inicio), lerDataHora(p.fim), cfg) > 0;
  const pausasAlmoco = pausas.filter(ehAlmoco);
  const almocoBatido = pausasAlmoco.length > 0;
  const intervalo = almocoBatido ? pausasAlmoco.reduce((soma, p) => soma + diffMin(p.inicio, p.fim), 0) : null;

  const almoco = almocoBatido ? 0
    : fechados.reduce((soma, r) => soma + minutosNoAlmoco(lerDataHora(r.entrada), lerDataHora(r.saida), cfg), 0);

  // Lanche (negativo = descontado; positivo = pausa batida que volta a contar como trabalho).
  // As demais pausas pertencem ao turno em que começam. Com lanche batido, a pausa real já fica fora
  // das horas; se o lanche não é descontado, ela é devolvida até a duração configurada.
  // Sem lanche batido, a duração configurada é descontada só quando o lanche é descontado.
  let lanche = 0;
  for (const t of turnosLanche(cfg)) {
    if (!t.minutos) continue;
    const pausasTurno = pausas.filter(p => !ehAlmoco(p) && horaDe(p.inicio) >= t.ini && horaDe(p.inicio) < t.fim);
    const batido = pausasTurno.reduce((soma, p) => soma + diffMin(p.inicio, p.fim), 0);
    if (batido) {
      if (!cfg.lancheDescontar) lanche += Math.min(batido, t.minutos);
    } else if (cfg.lancheDescontar) {
      const noTurno = fechados.reduce((soma, r) =>
        soma + minutosNaJanela(lerDataHora(r.entrada), lerDataHora(r.saida), t.ini, t.fim), 0);
      lanche -= Math.min(t.minutos, noTurno);
    }
  }

  const trabalhado = fechados.reduce((soma, r) => soma + diffMin(r.entrada, r.saida), 0) - almoco + lanche;
  return { trabalhado, almoco, lanche, almocoBatido, pausasAlmoco, intervalo };
}

function resumoDia(data, hoje = dataISO(new Date())) {
  const cfg = regrasDoDia(data);
  const diaUtil = cfg.dias.includes(lerData(data).getDay());
  const registros = registrosDoDia(data);
  const ocorrencia = estado.ocorrencias.find(o => o.data === data) || null;
  const ferias = ocorrencia ? null : feriasNaData(data);
  const emAndamento = registros.some(r => !r.saida);
  const { trabalhado, almoco, lanche, almocoBatido, pausasAlmoco, intervalo } = calcularTrabalho(registros, cfg);

  // CLT art. 71: o mínimo depende da jornada. Dia em andamento é avaliado pela jornada prevista.
  const jornada = diaUtil ? jornadaDoDia(data, cfg) : 0;
  const jornadaAvaliada = emAndamento ? Math.max(trabalhado, jornada) : trabalhado;
  const minimoIntervalo = intervaloMinimoCLT(jornadaAvaliada, cfg);
  const intervaloFaltante = almocoBatido ? Math.max(0, minimoIntervalo - intervalo) : 0;

  let atraso = 0;
  if (diaUtil && !ocorrencia && !ferias && registros.length) {
    const passou = minutosDoDia(horaDe(registros[0].entrada)) - minutosDoDia(cfg.inicio);
    if (passou > cfg.tolerancia) atraso = passou;
  }

  let status;
  let esperado = 0;
  let contaSaldo = false;
  if (ocorrencia) {
    status = ocorrencia.tipo;
    // Falta gera débito da jornada; atestado e folga abonam o dia.
    esperado = ocorrencia.tipo === 'falta' ? jornada : 0;
    contaSaldo = true;
  } else if (ferias) {
    // Férias abonam o dia; horas registradas nele entram como extra.
    status = 'ferias';
    contaSaldo = !emAndamento;
  } else if (registros.length) {
    status = emAndamento ? 'andamento' : 'trabalhado';
    esperado = jornada;
    contaSaldo = !emAndamento;
  } else if (!diaUtil) {
    status = 'descanso';
  } else if (data > hoje) {
    status = 'futuro';
  } else if (data === hoje) {
    status = 'hoje';
  } else {
    status = 'sem-registro';
  }

  const saldo = contaSaldo ? trabalhado - esperado : 0;
  return {
    data, diaUtil, registros, ocorrencia, ferias, trabalhado, almoco, lanche, emAndamento, atraso, status, esperado, saldo,
    almocoBatido, pausasAlmoco, intervalo, minimoIntervalo, intervaloFaltante,
  };
}

// Intervalo mínimo pela CLT (art. 71): acima de 6h, o configurado (1h, ou até 30 min por acordo
// coletivo); de 4h a 6h, 15 min; até 4h, nenhum.
function intervaloMinimoCLT(minutosTrabalhados, cfg = estado.config) {
  if (minutosTrabalhados > 6 * 60) return cfg.intervaloMinimo;
  if (minutosTrabalhados > 4 * 60) return 15;
  return 0;
}

function resumoMes(mes) {
  const hoje = dataISO(new Date());
  const dias = diasDoMes(mes).map(d => resumoDia(d, hoje));
  const r = {
    dias, trabalhado: 0, saldo: 0, diasTrabalhados: 0, minutosAtraso: 0, atrasos: [], faltas: [], atestados: [], folgas: [], ferias: [],
    semRegistro: [], almocosCurtos: [], minutosSuprimidos: 0,
  };
  for (const d of dias) {
    if (d.intervaloFaltante) { r.almocosCurtos.push(d); r.minutosSuprimidos += d.intervaloFaltante; }
    r.trabalhado += d.trabalhado;
    r.saldo += d.saldo;
    if (d.registros.length) r.diasTrabalhados++;
    if (d.atraso) { r.atrasos.push(d); r.minutosAtraso += d.atraso; }
    if (d.status === 'falta') r.faltas.push(d);
    if (d.status === 'atestado') r.atestados.push(d);
    if (d.status === 'folga') r.folgas.push(d);
    if (d.status === 'ferias') r.ferias.push(d);
    if (d.status === 'sem-registro') r.semRegistro.push(d);
  }
  return r;
}

const textoLanche = l =>
  `lanche ${l.manha} min manhã + ${l.tarde} min tarde (${l.descontar ? 'descontado' : 'não descontado'})`;

// Almoço do dia: intervalo real quando batido; senão, quanto foi descontado pelo horário fixo.
function textoAlmoco(d) {
  if (d.almocoBatido) return fmtDuracao(d.intervalo);
  return d.almoco ? `${fmtDuracao(d.almoco)} (fixo)` : '';
}

function situacao(d) {
  const alertas = [d.atraso && 'Atraso', d.intervaloFaltante && 'Almoço curto'].filter(Boolean);
  return alertas.length ? alertas.join(' · ') : ROTULO_STATUS[d.status];
}

const ROTULO_STATUS = {
  trabalhado: 'Normal', andamento: 'Em andamento', descanso: 'Descanso', futuro: '',
  hoje: 'Hoje', 'sem-registro': 'Sem registro', falta: 'Falta', atestado: 'Atestado', folga: 'Folga / feriado',
  ferias: 'Férias',
};

/* ============================== Ações ============================== */

function baterPonto() {
  const agora = new Date();
  const agoraStr = dataHoraLocal(agora);
  const aberto = registroAberto();

  if (aberto) {
    const duracao = diffMin(aberto.entrada, agoraStr);
    if (duracao < 1) {
      avisar('Aguarde ao menos 1 minuto entre a entrada e a saída.', true);
      return;
    }
    if (duracao > MAX_REGISTRO) {
      avisar(`A entrada de ${fmtDataHora(aberto.entrada)} ficou aberta por mais de 24h. Corrija a saída em Registros.`, true);
      iniciarEdicao(aberto.id);
      return;
    }
    aberto.saida = agoraStr;
    aberto.saidaOrigem = 'agora';
    aberto.saidaRegistradaEm = agora.toISOString();
    avisar(`Saída registrada às ${horaDe(agoraStr)}.`);
  } else {
    estado.registros.push({
      id: novoId(),
      entrada: agoraStr,
      saida: null,
      obs: '',
      entradaOrigem: 'agora',
      entradaRegistradaEm: agora.toISOString(),
    });
    avisar(`Entrada registrada às ${horaDe(agoraStr)}.`);
  }
  salvar();
  renderizarTudo();
}

function validarRegistro(entrada, saida, ignorarId) {
  if (!RE_DATA_HORA.test(entrada)) return 'Informe a data e a hora de entrada.';
  const agora = new Date();
  if (lerDataHora(entrada) > agora) return 'A entrada não pode estar no futuro.';
  if (saida) {
    const duracao = diffMin(entrada, saida);
    if (duracao <= 0) return 'A saída precisa ser depois da entrada.';
    if (duracao > MAX_REGISTRO) return 'Um registro não pode passar de 24 horas.';
    if (lerDataHora(saida) > agora) return 'A saída não pode estar no futuro.';
  } else if (estado.registros.some(r => !r.saida && r.id !== ignorarId)) {
    return 'Já existe um registro sem saída. Feche-o antes de abrir outro.';
  }

  const ini = lerDataHora(entrada);
  const fim = saida ? lerDataHora(saida) : ini;
  for (const r of estado.registros) {
    if (r.id === ignorarId) continue;
    const rIni = lerDataHora(r.entrada);
    const rFim = r.saida ? lerDataHora(r.saida) : rIni;
    // Registro sem saída conta como um ponto no tempo (início = fim).
    const sobrepoe = (ini < rFim && rIni < fim) || +ini === +rIni;
    if (sobrepoe) return `Esse horário se sobrepõe ao registro de ${fmtDataHora(r.entrada)}.`;
  }
  return null;
}

// Junta os campos separados de data e hora no formato salvo ("AAAA-MM-DDTHH:MM").
function lerCamposRegistro() {
  const entradaData = $('#reg-entrada-data').value;
  const entradaHora = $('#reg-entrada-hora').value;
  const saidaData = $('#reg-saida-data').value;
  const saidaHora = $('#reg-saida-hora').value;

  if (!entradaData || !entradaHora) return { erro: 'Informe a data e a hora de entrada.' };
  if (saidaData && !saidaHora) return { erro: 'Informe a hora de saída ou apague a data de saída.' };

  return {
    entrada: `${entradaData}T${entradaHora}`,
    saida: saidaHora ? `${saidaData || entradaData}T${saidaHora}` : null,
  };
}

function preencherCamposRegistro(entrada, saida) {
  $('#reg-entrada-data').value = entrada ? entrada.slice(0, 10) : '';
  $('#reg-entrada-hora').value = entrada ? horaDe(entrada) : '';
  $('#reg-saida-data').value = saida ? saida.slice(0, 10) : '';
  $('#reg-saida-hora').value = saida ? horaDe(saida) : '';
}

function salvarRegistro(evento) {
  evento.preventDefault();
  const { entrada, saida, erro: erroCampos } = lerCamposRegistro();
  if (erroCampos) { avisar(erroCampos, true); return; }
  const obs = $('#reg-obs').value.trim();

  const erro = validarRegistro(entrada, saida, editandoId);
  if (erro) { avisar(erro, true); return; }

  const agoraIso = new Date().toISOString();
  if (editandoId) {
    const r = estado.registros.find(x => x.id === editandoId);
    if (r.entrada !== entrada) {
      r.entrada = entrada;
      r.entradaOrigem = 'manual';
      r.entradaRegistradaEm = agoraIso;
    }
    if (r.saida !== saida) {
      r.saida = saida;
      r.saidaOrigem = saida ? 'manual' : null;
      r.saidaRegistradaEm = saida ? agoraIso : null;
    }
    r.obs = obs;
    r.editadoEm = agoraIso;
    avisar('Registro atualizado.');
  } else {
    estado.registros.push({
      id: novoId(),
      entrada,
      saida,
      obs,
      entradaOrigem: 'manual',
      entradaRegistradaEm: agoraIso,
      saidaOrigem: saida ? 'manual' : null,
      saidaRegistradaEm: saida ? agoraIso : null,
    });
    avisar('Registro salvo.');
  }
  salvar();
  cancelarEdicao();
  $('#hist-mes').value = entrada.slice(0, 7);
  renderizarTudo();
}

function iniciarEdicao(id) {
  const r = estado.registros.find(x => x.id === id);
  if (!r) return;
  editandoId = id;
  preencherCamposRegistro(r.entrada, r.saida);
  $('#reg-obs').value = r.obs || '';
  $('#titulo-form-registro').textContent = `Editando registro de ${fmtData(r.entrada.slice(0, 10))}`;
  $('#btn-cancelar-edicao').hidden = false;
  abrirAba('registros');
  $('#cartao-form-registro').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelarEdicao() {
  editandoId = null;
  $('#form-registro').reset();
  preencherCamposRegistro(dataHoraLocal(new Date()), null);
  $('#titulo-form-registro').textContent = 'Registro manual';
  $('#btn-cancelar-edicao').hidden = true;
}

function excluirRegistro(id) {
  const r = estado.registros.find(x => x.id === id);
  if (!r || !confirm(`Excluir o registro de entrada ${fmtDataHora(r.entrada)}?`)) return;
  estado.registros = estado.registros.filter(x => x.id !== id);
  if (editandoId === id) cancelarEdicao();
  salvar();
  renderizarTudo();
  avisar('Registro excluído.');
}

function salvarOcorrencia(evento) {
  evento.preventDefault();
  const data = $('#oc-data').value;
  const tipo = $('#oc-tipo').value;
  const obs = $('#oc-obs').value.trim();
  if (!RE_DATA.test(data)) { avisar('Informe a data.', true); return; }

  const existente = estado.ocorrencias.find(o => o.data === data);
  if (existente && !confirm(`Já existe "${TIPOS[existente.tipo]}" em ${fmtData(data)}. Substituir?`)) return;
  if (tipo === 'falta' && registrosDoDia(data).length &&
      !confirm('Há registros de ponto nesse dia. Marcar como falta mesmo assim?')) return;

  estado.ocorrencias = estado.ocorrencias.filter(o => o.data !== data);
  estado.ocorrencias.push({ id: novoId(), data, tipo, obs, registradoEm: new Date().toISOString() });
  salvar();
  $('#form-ocorrencia').reset();
  $('#oc-data').value = dataISO(new Date());
  $('#hist-mes').value = data.slice(0, 7);
  renderizarTudo();
  avisar(`${TIPOS[tipo]} registrada em ${fmtData(data)}.`);
}

function excluirOcorrencia(id) {
  const o = estado.ocorrencias.find(x => x.id === id);
  if (!o || !confirm(`Excluir "${TIPOS[o.tipo]}" de ${fmtData(o.data)}?`)) return;
  estado.ocorrencias = estado.ocorrencias.filter(x => x.id !== id);
  salvar();
  renderizarTudo();
  avisar('Ocorrência excluída.');
}

function salvarFerias(evento) {
  evento.preventDefault();
  const ano = Number($('#fe-ano').value);
  const dias = Number($('#fe-dias').value);
  const oficialInicio = $('#fe-oficial-inicio').value;
  const oficialFim = $('#fe-oficial-fim').value;
  const realInicio = $('#fe-real-inicio').value;
  const realFim = $('#fe-real-fim').value;
  const obs = $('#fe-obs').value.trim();

  if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) { avisar('Informe o ano de referência.', true); return; }
  if (!Number.isInteger(dias) || dias < 1 || dias > 30) { avisar('Informe os dias de gozo (de 1 a 30).', true); return; }
  if (!RE_DATA.test(oficialInicio) || !RE_DATA.test(oficialFim)) { avisar('Informe o período oficial.', true); return; }
  if (oficialFim < oficialInicio) { avisar('O último dia oficial precisa ser depois do primeiro.', true); return; }
  if (Boolean(realInicio) !== Boolean(realFim)) { avisar('Informe o primeiro e o último dia reais, ou deixe os dois vazios.', true); return; }
  if (realInicio && realFim < realInicio) { avisar('O último dia real precisa ser depois do primeiro.', true); return; }

  const nova = { id: editandoFeriasId || novoId(), ano, dias, oficialInicio, oficialFim, realInicio, realFim, obs };
  const periodo = periodoFerias(nova);
  const conflito = estado.ferias.find(f => f.id !== nova.id &&
    periodoFerias(f).inicio <= periodo.fim && periodo.inicio <= periodoFerias(f).fim);
  if (conflito) { avisar(`O período coincide com as férias de ${fmtData(periodoFerias(conflito).inicio)}.`, true); return; }

  const anterior = estado.ferias.find(f => f.id === nova.id);
  estado.ferias = [...estado.ferias.filter(f => f.id !== nova.id),
    { ...nova, registradoEm: anterior?.registradoEm || new Date().toISOString(), ...(anterior && { editadoEm: new Date().toISOString() }) }];
  salvar();
  cancelarEdicaoFerias();
  renderizarTudo();
  const { avisos } = avisosFerias(ano);
  avisar(avisos.length ? `Férias salvas. Atenção: ${avisos[0]}` : 'Férias salvas.', avisos.length > 0);
}

function iniciarEdicaoFerias(id) {
  const f = estado.ferias.find(x => x.id === id);
  if (!f) return;
  editandoFeriasId = id;
  $('#fe-ano').value = f.ano;
  $('#fe-dias').value = f.dias;
  $('#fe-oficial-inicio').value = f.oficialInicio;
  $('#fe-oficial-fim').value = f.oficialFim;
  $('#fe-real-inicio').value = f.realInicio;
  $('#fe-real-fim').value = f.realFim;
  $('#fe-obs').value = f.obs || '';
  $('#titulo-form-ferias').textContent = `Editando férias de ${f.ano}`;
  $('#btn-cancelar-ferias').hidden = false;
  abrirAba('registros');
  $('#cartao-ferias').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelarEdicaoFerias() {
  editandoFeriasId = null;
  $('#form-ferias').reset();
  $('#fe-ano').value = new Date().getFullYear();
  $('#titulo-form-ferias').textContent = 'Férias';
  $('#btn-cancelar-ferias').hidden = true;
}

function excluirFerias(id) {
  const f = estado.ferias.find(x => x.id === id);
  if (!f) return;
  const p = periodoFerias(f);
  if (!confirm(`Excluir as férias de ${fmtData(p.inicio)} a ${fmtData(p.fim)}?`)) return;
  estado.ferias = estado.ferias.filter(x => x.id !== id);
  if (editandoFeriasId === id) cancelarEdicaoFerias();
  salvar();
  renderizarTudo();
  avisar('Férias excluídas.');
}

// Ao preencher o período oficial, sugere os dias de gozo e o período real iguais a ele.
function sugerirFerias(evento) {
  const inicio = $('#fe-oficial-inicio').value;
  const fim = $('#fe-oficial-fim').value;
  if (!['fe-oficial-inicio', 'fe-oficial-fim'].includes(evento.target.id) || !inicio || !fim || fim < inicio) return;
  if (!$('#fe-dias').value) $('#fe-dias').value = Math.min(30, diasCorridos(inicio, fim));
  if (!$('#fe-real-inicio').value && !$('#fe-real-fim').value) {
    $('#fe-real-inicio').value = inicio;
    $('#fe-real-fim').value = fim;
  }
}

function salvarConfig(evento) {
  evento.preventDefault();
  const inicio = $('#cfg-inicio').value;
  const fim = $('#cfg-fim').value;
  const almocoInicio = $('#cfg-almoco-inicio').value;
  const almocoFim = $('#cfg-almoco-fim').value;
  const tolerancia = Number($('#cfg-tolerancia').value) || 0;
  const intervaloMinimo = Number($('#cfg-intervalo-minimo').value) || 0;
  const dias = [...document.querySelectorAll('#cfg-dias input:checked')].map(i => Number(i.value));
  const cargaMinutos = Math.round(Number($('#cfg-carga').value) * 60);
  const cargaDesde = $('#cfg-carga-desde').value;
  const almocoDesde = $('#cfg-almoco-desde').value;
  const lancheManha = Number($('#cfg-lanche-manha').value || 0);
  const lancheTarde = Number($('#cfg-lanche-tarde').value || 0);
  const lancheDescontar = $('#cfg-lanche-descontar').checked;
  const lancheDesde = $('#cfg-lanche-desde').value;

  if (!Number.isFinite(cargaMinutos) || cargaMinutos <= 0 || cargaMinutos > 7 * 24 * 60) {
    avisar('Informe a carga horária semanal em horas.', true); return;
  }
  if (!RE_DATA.test(cargaDesde)) { avisar('Informe a partir de quando vale a carga horária.', true); return; }
  if (!RE_HORA.test(inicio) || !RE_HORA.test(fim)) { avisar('Informe os horários de entrada e saída.', true); return; }
  if (inicio === fim) { avisar('A entrada e a saída não podem ser iguais.', true); return; }
  if (Boolean(almocoInicio) !== Boolean(almocoFim)) { avisar('Informe o início e o fim do almoço, ou deixe os dois vazios.', true); return; }
  if (almocoInicio && almocoFim <= almocoInicio) { avisar('O fim do almoço precisa ser depois do início.', true); return; }
  if (!RE_DATA.test(almocoDesde)) { avisar('Informe a partir de quando vale o horário de almoço.', true); return; }
  const lancheValido = n => Number.isInteger(n) && n >= 0 && n <= 120;
  if (!lancheValido(lancheManha) || !lancheValido(lancheTarde)) { avisar('Informe o lanche em minutos inteiros, de 0 a 120.', true); return; }
  if (!RE_DATA.test(lancheDesde)) { avisar('Informe a partir de quando vale o lanche.', true); return; }
  if (!dias.length) { avisar('Marque pelo menos um dia de trabalho.', true); return; }
  if (tolerancia < 0 || intervaloMinimo < 0) { avisar('Use valores positivos.', true); return; }

  const cargas = comVigencia(estado.config.cargas, cargaDesde, { minutos: cargaMinutos },
    c => c.minutos === cargaMinutos);
  const almocos = comVigencia(estado.config.almocos, almocoDesde, { inicio: almocoInicio, fim: almocoFim },
    a => a.inicio === almocoInicio && a.fim === almocoFim);
  const lanches = comVigencia(estado.config.lanches, lancheDesde,
    { manha: lancheManha, tarde: lancheTarde, descontar: lancheDescontar },
    l => l.manha === lancheManha && l.tarde === lancheTarde && l.descontar === lancheDescontar);

  const nova = { definida: true, inicio, fim, intervaloMinimo, tolerancia, dias: dias.sort(), cargas, almocos, lanches };
  if (jornadaPrevista({ ...nova, almocoInicio, almocoFim, lancheManha, lancheTarde, lancheDescontar }) <= 0) {
    avisar('O almoço e o lanche ocupam toda a jornada.', true); return;
  }

  estado.config = nova;
  salvar();
  renderizarTudo();
  renderizarConfig();
  avisar('Configurações salvas.');
}

/* ============================== Backup ============================== */

function baixar(nomeArquivo, conteudo, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nomeArquivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportarBackup() {
  const dados = { app: 'meu-ponto', versao: 1, exportadoEm: new Date().toISOString(), ...estado };
  baixar(`meu-ponto-backup-${dataISO(new Date())}.json`, JSON.stringify(dados, null, 2), 'application/json');
}

function importarBackup(evento) {
  const arquivo = evento.target.files[0];
  evento.target.value = '';
  if (!arquivo) return;
  const leitor = new FileReader();
  leitor.onload = () => {
    let dados;
    try {
      dados = JSON.parse(leitor.result);
    } catch {
      avisar('Arquivo inválido: não é um backup do Meu Ponto.', true);
      return;
    }
    if (!dados || !Array.isArray(dados.registros)) {
      avisar('Arquivo inválido: não é um backup do Meu Ponto.', true);
      return;
    }
    const novo = normalizar(dados);
    const msg = `Restaurar ${novo.registros.length} registro(s) e ${novo.ocorrencias.length} ocorrência(s)? ` +
      'Os dados atuais deste navegador serão substituídos.';
    if (!confirm(msg)) return;
    estado = novo;
    salvar();
    cancelarEdicao();
    renderizarTudo();
    renderizarConfig();
    avisar('Backup restaurado.');
  };
  leitor.readAsText(arquivo);
}

function apagarTudo() {
  if (!confirm('Apagar TODOS os registros e configurações deste navegador? Recomendamos baixar um backup antes.')) return;
  if (!confirm('Tem certeza? Essa ação não pode ser desfeita.')) return;
  estado = estadoPadrao();
  salvar();
  cancelarEdicao();
  renderizarTudo();
  renderizarConfig();
  avisar('Todos os dados foram apagados.');
}

function exportarCSV() {
  const mes = $('#rel-mes').value;
  const { dias } = resumoMes(mes);
  const linhas = [['Data', 'Dia', 'Entrada', 'Saída', 'Almoço', 'Almoço abaixo do mínimo', 'Trabalhado', 'Atraso', 'Saldo', 'Situação', 'Observação']];
  for (const d of dias) {
    const obs = [d.ocorrencia?.obs, ...d.registros.map(r => r.obs)].filter(Boolean).join(' | ');
    linhas.push([
      fmtData(d.data),
      DIAS_CURTOS[lerData(d.data).getDay()],
      d.registros.map(r => horaDe(r.entrada)).join(' / '),
      d.registros.map(r => (r.saida ? horaDe(r.saida) : '')).join(' / '),
      textoAlmoco(d),
      d.intervaloFaltante ? fmtDuracao(d.intervaloFaltante) : '',
      d.registros.length ? fmtDuracao(d.trabalhado) : '',
      d.atraso ? fmtDuracao(d.atraso) : '',
      d.saldo ? fmtDuracao(d.saldo, true) : '',
      situacao(d),
      obs,
    ]);
  }
  const csv = linhas.map(l => l.map(c => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  baixar(`meu-ponto-${mes}.csv`, '﻿' + csv, 'text/csv;charset=utf-8');
}

/* ============================== Interface ============================== */

const $ = seletor => document.querySelector(seletor);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let temporizadorAviso;
function avisar(texto, erro = false) {
  const el = $('#aviso');
  el.textContent = texto;
  el.classList.toggle('erro', erro);
  el.classList.add('visivel');
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => el.classList.remove('visivel'), erro ? 5000 : 3000);
}

function abrirAba(nome) {
  if (!document.getElementById(`aba-${nome}`)) nome = 'hoje';
  document.querySelectorAll('.abas button').forEach(b => {
    if (b.dataset.aba === nome) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.aba').forEach(s => s.classList.toggle('ativa', s.id === `aba-${nome}`));
  history.replaceState(null, '', `#${nome}`);
}

function textoOrigem(origem, quando) {
  if (!origem) return '';
  return origem === 'agora'
    ? `gravada no momento do clique em ${fmtIso(quando)}`
    : `informada manualmente em ${fmtIso(quando)}`;
}

function htmlRegistro(r) {
  const mesmoDia = !r.saida || r.saida.slice(0, 10) === r.entrada.slice(0, 10);
  const saidaTxt = r.saida ? (mesmoDia ? horaDe(r.saida) : fmtDataHora(r.saida)) : '—';
  const duracao = r.saida ? fmtDuracao(diffMin(r.entrada, r.saida)) : 'em aberto';
  const selo = origem => (origem === 'agora'
    ? '<span class="selo ok">no momento</span>'
    : origem ? '<span class="selo">manual</span>' : '');

  return `
    <li class="registro">
      <div class="registro-horas">
        <span><small>Entrada</small><strong>${horaDe(r.entrada)}</strong>${selo(r.entradaOrigem)}</span>
        <span><small>Saída</small><strong>${saidaTxt}</strong>${selo(r.saidaOrigem)}</span>
        <span><small>Duração</small><strong>${duracao}</strong></span>
      </div>
      ${r.obs ? `<p class="obs">${esc(r.obs)}</p>` : ''}
      <div class="registro-rodape">
        <details>
          <summary>Comprovação</summary>
          <p>Entrada ${textoOrigem(r.entradaOrigem, r.entradaRegistradaEm)}.</p>
          ${r.saida ? `<p>Saída ${textoOrigem(r.saidaOrigem, r.saidaRegistradaEm)}.</p>` : ''}
          ${r.editadoEm ? `<p>Última edição em ${fmtIso(r.editadoEm)}.</p>` : ''}
        </details>
        <div class="registro-acoes">
          <button type="button" class="link" data-acao="editar" data-id="${r.id}">Editar</button>
          <button type="button" class="link perigo" data-acao="excluir" data-id="${r.id}">Excluir</button>
        </div>
      </div>
    </li>`;
}

function htmlOcorrencia(o) {
  return `
    <li class="ocorrencia">
      <div>
        <span class="selo ${o.tipo}">${TIPOS[o.tipo]}</span>
        ${o.obs ? `<p>${esc(o.obs)}</p>` : ''}
      </div>
      <button type="button" class="link perigo" data-acao="excluir-ocorrencia" data-id="${o.id}">Excluir</button>
    </li>`;
}

function renderizarRelogio() {
  const agora = new Date();
  $('#relogio-hora').textContent = agora.toLocaleTimeString('pt-BR');
  const data = agora.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('#relogio-data').textContent = data[0].toUpperCase() + data.slice(1);
}

function renderizarHoje() {
  const agora = new Date();
  const hoje = dataISO(agora);
  const cfg = estado.config;
  const dia = resumoDia(hoje, hoje);
  const aberto = registroAberto();

  $('#aviso-config').hidden = cfg.definida;

  const botao = $('#btn-bater');
  botao.textContent = aberto ? 'Registrar saída' : 'Registrar entrada';
  botao.classList.toggle('saida', Boolean(aberto));

  let status;
  if (aberto && aberto.entrada.slice(0, 10) !== hoje) {
    status = `Há uma entrada em aberto desde <strong>${fmtDataHora(aberto.entrada)}</strong>.`;
  } else if (aberto) {
    // Quanto o registro aberto acrescenta ao dia se fosse fechado agora (já com almoço e lanche).
    const comSaidaAgora = dia.registros.map(r => (r === aberto ? { ...r, saida: dataHoraLocal(agora) } : r));
    const decorrido = calcularTrabalho(comSaidaAgora, regrasDoDia(hoje)).trabalhado - dia.trabalhado;
    status = `Trabalhando desde <strong>${horaDe(aberto.entrada)}</strong> · ${fmtDuracao(Math.max(0, decorrido))}`;
  } else if (dia.ocorrencia) {
    status = `Hoje está marcado como <strong>${TIPOS[dia.ocorrencia.tipo]}</strong>.`;
  } else if (dia.ferias) {
    const { fim } = periodoFerias(dia.ferias);
    status = `Você está de <strong>férias</strong> até ${fmtData(fim)}. Retorno em ${fmtData(somarDias(fim, 1))}.`;
  } else if (dia.registros.length) {
    status = `Trabalhado hoje: <strong>${fmtDuracao(dia.trabalhado)}</strong>` +
      (dia.esperado ? ` · saldo <strong>${fmtDuracao(dia.saldo, true)}</strong>` : '');
  } else if (dia.diaUtil) {
    status = `Entrada prevista às <strong>${cfg.inicio}</strong>.`;
  } else {
    status = 'Hoje não é dia de trabalho.';
  }
  if (dia.atraso) status += `<br><span class="txt-alerta">Atraso de ${fmtDuracao(dia.atraso)} na entrada.</span>`;
  if (dia.almocoBatido) {
    status += dia.intervaloFaltante
      ? `<br><span class="txt-alerta">Almoço de ${fmtDuracao(dia.intervalo)}: ${fmtDuracao(dia.intervaloFaltante)} abaixo do mínimo de ${fmtDuracao(dia.minimoIntervalo)}.</span>`
      : `<br>Almoço de ${fmtDuracao(dia.intervalo)}.`;
  }
  $('#status-hoje').innerHTML = status;

  const lista = [...dia.registros];
  if (aberto && !lista.includes(aberto)) lista.unshift(aberto);
  $('#lista-hoje').innerHTML = lista.length
    ? lista.map(htmlRegistro).join('')
    : '<li class="vazio">Nenhum registro hoje.</li>';
}

function renderizarHistorico() {
  const mes = $('#hist-mes').value;
  const hoje = dataISO(new Date());
  const dias = diasDoMes(mes).reverse()
    .map(d => resumoDia(d, hoje))
    .filter(d => d.registros.length || d.ocorrencia);

  $('#lista-historico').innerHTML = dias.length ? dias.map(d => {
    const semana = DIAS_CURTOS[lerData(d.data).getDay()];
    const ajustes = [
      d.almoco && `−${fmtDuracao(d.almoco)} almoço`,
      d.lanche < 0 && `${fmtDuracao(d.lanche)} lanche`,
      d.lanche > 0 && `+${fmtDuracao(d.lanche)} lanche pago`,
    ].filter(Boolean).join(', ');
    const total = d.registros.length ? `${fmtDuracao(d.trabalhado)}${ajustes ? ` (${ajustes})` : ''}` : '';
    const atraso = (d.atraso ? ` <span class="selo atraso">atraso ${fmtDuracao(d.atraso)}</span>` : '') +
      (d.intervaloFaltante ? ` <span class="selo atraso">almoço ${fmtDuracao(d.intervalo)}</span>` : '');
    return `
      <div class="grupo-dia">
        <h3>${semana}, ${fmtData(d.data)}${atraso}<span>${total}</span></h3>
        <ul class="lista">
          ${d.ocorrencia ? htmlOcorrencia(d.ocorrencia) : ''}
          ${d.registros.map(htmlRegistro).join('')}
        </ul>
      </div>`;
  }).join('') : '<p class="vazio">Nenhum registro neste mês.</p>';
}

function indicador(rotulo, valor, detalhe = '', classe = '') {
  return `<div class="indicador ${classe}"><small>${rotulo}</small><strong>${valor}</strong>${detalhe ? `<em>${detalhe}</em>` : ''}</div>`;
}

function renderizarRelatorio() {
  const mes = $('#rel-mes').value;
  const ultimoDia = diasDoMes(mes).at(-1);
  // Cabeçalho com as regras vigentes no fim do mês, avisando quando mudaram durante ele.
  const cfg = regrasDoDia(ultimoDia);
  const r = resumoMes(mes);

  $('#titulo-relatorio').textContent = `Relatório — ${nomeMes(mes)}`;
  const diasTxt = ORDEM_DIAS.filter(d => cfg.dias.includes(d)).map(d => DIAS_CURTOS[d]).join(', ');
  const carga = cargaVigente(ultimoDia, cfg);
  const almoco = almocoVigente(ultimoDia, cfg);
  const lanche = lancheVigente(ultimoDia, cfg);
  const mudouNoMes = item => item.desde > `${mes}-01` && item.desde <= ultimoDia;
  const desde = item => (mudouNoMes(item) ? ` (desde ${fmtData(item.desde)})` : '');
  $('#rel-jornada').textContent =
    `Horário: ${cfg.inicio} às ${cfg.fim} · ` +
    `${temAlmoco(cfg) ? `almoço ${cfg.almocoInicio} às ${cfg.almocoFim}` : 'sem almoço'}${desde(almoco)} · ` +
    (lanche.manha || lanche.tarde ? `${textoLanche(lanche)}${desde(lanche)} · ` : '') +
    (carga ? `carga semanal ${fmtDuracao(carga.minutos)}${desde(carga)} · ` : '') +
    `jornada ${fmtDuracao(jornadaDoDia(ultimoDia, cfg))} · tolerância ${cfg.tolerancia} min · ${diasTxt}`;

  const classeSaldo = r.saldo > 0 ? 'positivo' : r.saldo < 0 ? 'negativo' : '';
  $('#resumo-mes').innerHTML = [
    indicador('Horas trabalhadas', fmtDuracao(r.trabalhado), `${r.diasTrabalhados} dia(s)`),
    indicador(r.saldo >= 0 ? 'Horas extras' : 'Horas devidas', fmtDuracao(r.saldo, true), 'saldo do mês', classeSaldo),
    indicador('Atrasos', r.atrasos.length, r.atrasos.length ? `total ${fmtDuracao(r.minutosAtraso)}` : '', r.atrasos.length ? 'alerta' : ''),
    indicador('Faltas', r.faltas.length, '', r.faltas.length ? 'negativo' : ''),
    indicador('Atestados', r.atestados.length),
    indicador('Férias', r.ferias.length, 'dia(s) no mês'),
    indicador('Sem registro', r.semRegistro.length, 'dias úteis passados', r.semRegistro.length ? 'alerta' : ''),
    indicador('Almoço curto', r.almocosCurtos.length,
      r.almocosCurtos.length ? `faltaram ${fmtDuracao(r.minutosSuprimidos)}` : 'abaixo do mínimo', r.almocosCurtos.length ? 'alerta' : ''),
  ].join('');

  $('#lista-almocos').innerHTML = r.almocosCurtos.length ? `
    <table class="tabela-simples">
      <thead><tr><th>Data</th><th>Saída</th><th>Volta</th><th>Intervalo</th><th>Faltou</th></tr></thead>
      <tbody>${r.almocosCurtos.map(d => `
        <tr>
          <td>${DIAS_CURTOS[lerData(d.data).getDay()]}, ${fmtData(d.data)}</td>
          <td>${d.pausasAlmoco.map(p => horaDe(p.inicio)).join(' / ')}</td>
          <td>${d.pausasAlmoco.map(p => horaDe(p.fim)).join(' / ')}</td>
          <td>${fmtDuracao(d.intervalo)}</td>
          <td class="num-neg">${fmtDuracao(d.intervaloFaltante)}</td>
        </tr>`).join('')}
      </tbody>
      <tfoot><tr><td colspan="4">Total suprimido no mês</td><td class="num-neg">${fmtDuracao(r.minutosSuprimidos)}</td></tr></tfoot>
    </table>
    <p class="dica">Pela CLT (art. 71, §4º), o intervalo não concedido deve ser pago com acréscimo de 50% sobre o tempo suprimido. Só são avaliados os dias em que a saída e a volta do almoço foram registradas.</p>`
    : `<p class="vazio">Nenhum almoço abaixo do mínimo neste mês.</p>
       <p class="dica">Só são avaliados os dias em que a saída e a volta do almoço foram registradas.</p>`;

  $('#lista-atrasos').innerHTML = r.atrasos.length ? `
    <table class="tabela-simples">
      <thead><tr><th>Data</th><th>Previsto</th><th>Chegada</th><th>Atraso</th></tr></thead>
      <tbody>${r.atrasos.map(d => `
        <tr>
          <td>${DIAS_CURTOS[lerData(d.data).getDay()]}, ${fmtData(d.data)}</td>
          <td>${cfg.inicio}</td>
          <td>${horaDe(d.registros[0].entrada)}</td>
          <td class="num-neg">${fmtDuracao(d.atraso)}</td>
        </tr>`).join('')}
      </tbody>
    </table>` : '<p class="vazio">Nenhum atraso neste mês. 🎉</p>';

  const ocorrencias = [...r.faltas, ...r.atestados, ...r.folgas].sort((a, b) => a.data.localeCompare(b.data));
  $('#lista-ocorrencias').innerHTML = ocorrencias.length ? `
    <table class="tabela-simples">
      <thead><tr><th>Data</th><th>Tipo</th><th>Observação</th></tr></thead>
      <tbody>${ocorrencias.map(d => `
        <tr>
          <td>${DIAS_CURTOS[lerData(d.data).getDay()]}, ${fmtData(d.data)}</td>
          <td><span class="selo ${d.ocorrencia.tipo}">${TIPOS[d.ocorrencia.tipo]}</span></td>
          <td>${esc(d.ocorrencia.obs) || '—'}</td>
        </tr>`).join('')}
      </tbody>
    </table>` : '<p class="vazio">Nenhuma falta, atestado ou folga neste mês.</p>';

  const numero = min => (min ? `<span class="${min > 0 ? 'num-pos' : 'num-neg'}">${fmtDuracao(min, true)}</span>` : '');
  $('#tabela-mes').innerHTML = `
    <thead><tr><th>Data</th><th>Entrada</th><th>Saída</th><th>Almoço</th><th>Trabalhado</th><th>Atraso</th><th>Saldo</th><th>Situação</th></tr></thead>
    <tbody>${r.dias.map(d => {
      const classe = d.atraso || d.intervaloFaltante ? 'atraso' : d.status;
      const entradas = d.registros.map(x => horaDe(x.entrada)).join(' / ');
      const saidas = d.registros.map(x => (x.saida ? horaDe(x.saida) : '…')).join(' / ');
      return `
        <tr class="${classe}">
          <td>${fmtData(d.data).slice(0, 5)} <small>${DIAS_CURTOS[lerData(d.data).getDay()]}</small></td>
          <td>${entradas}</td>
          <td>${saidas}</td>
          <td${d.intervaloFaltante ? ' class="num-neg"' : ''}>${textoAlmoco(d)}</td>
          <td>${d.registros.length ? fmtDuracao(d.trabalhado) : ''}</td>
          <td>${d.atraso ? fmtDuracao(d.atraso) : ''}</td>
          <td>${numero(d.saldo)}</td>
          <td>${situacao(d)}</td>
        </tr>`;
    }).join('')}
    </tbody>
    <tfoot><tr><td colspan="4">Total</td><td>${fmtDuracao(r.trabalhado)}</td><td>${r.minutosAtraso ? fmtDuracao(r.minutosAtraso) : ''}</td><td>${numero(r.saldo)}</td><td></td></tr></tfoot>`;
}

function renderizarConfig() {
  const cfg = estado.config;
  $('#cfg-inicio').value = cfg.inicio;
  $('#cfg-fim').value = cfg.fim;
  $('#cfg-intervalo-minimo').value = cfg.intervaloMinimo;
  $('#cfg-tolerancia').value = cfg.tolerancia;
  const hoje = dataISO(new Date());
  const almoco = almocoVigente(hoje, cfg);
  const textoAlmocoCfg = a => (a.inicio ? `${a.inicio} às ${a.fim}` : 'sem almoço');
  $('#cfg-almoco-inicio').value = almoco.inicio;
  $('#cfg-almoco-fim').value = almoco.fim;
  $('#cfg-almoco-desde').value = almoco.desde > hoje ? almoco.desde : hoje;
  $('#cfg-almocos').textContent = cfg.almocos.length > 1
    ? 'Histórico: ' + cfg.almocos.map((a, i) =>
      `${textoAlmocoCfg(a)} ${i ? `desde ${fmtData(a.desde)}` : `antes de ${fmtData(cfg.almocos[1].desde)}`}`).join(' · ')
    : '';
  const lanche = vigenteEm(cfg.lanches, hoje) || cfg.lanches[0];
  $('#cfg-lanche-manha').value = lanche.manha;
  $('#cfg-lanche-tarde').value = lanche.tarde;
  $('#cfg-lanche-descontar').checked = lanche.descontar;
  $('#cfg-lanche-desde').value = lanche.desde > hoje ? lanche.desde : hoje;
  $('#cfg-lanches').textContent = cfg.lanches.length > 1
    ? 'Histórico: ' + cfg.lanches.map(l => `${textoLanche(l)} desde ${fmtData(l.desde)}`).join(' · ')
    : `Vale desde ${fmtData(cfg.lanches[0].desde)}.`;
  const carga = cargaVigente(hoje, cfg) || cfg.cargas[0];
  $('#cfg-carga').value = carga.minutos / 60;
  $('#cfg-carga-desde').value = carga.desde > hoje ? carga.desde : hoje;
  $('#cfg-cargas').innerHTML = cfg.cargas.length > 1
    ? 'Histórico: ' + cfg.cargas.map(c => `${fmtDuracao(c.minutos)} desde ${fmtData(c.desde)}`).join(' · ')
    : `Vale desde ${fmtData(cfg.cargas[0].desde)}.`;
  $('#cfg-dias').innerHTML = ORDEM_DIAS.map(d => `
    <label><input type="checkbox" value="${d}" ${cfg.dias.includes(d) ? 'checked' : ''}>${DIAS_CURTOS[d]}</label>`).join('');
  atualizarPreviaJornada();
}

function atualizarPreviaJornada() {
  const inicio = $('#cfg-inicio').value;
  const fim = $('#cfg-fim').value;
  const dias = document.querySelectorAll('#cfg-dias input:checked').length;
  if (!RE_HORA.test(inicio) || !RE_HORA.test(fim) || inicio === fim) {
    $('#cfg-jornada').textContent = '';
    return;
  }
  const cfg = {
    inicio, fim, almocoInicio: $('#cfg-almoco-inicio').value, almocoFim: $('#cfg-almoco-fim').value,
    lancheManha: Number($('#cfg-lanche-manha').value) || 0, lancheTarde: Number($('#cfg-lanche-tarde').value) || 0,
    lancheDescontar: $('#cfg-lanche-descontar').checked,
  };
  const diaria = jornadaPrevista(cfg);
  const fimDia = new Date(2000, 0, 3, 0, minutosDoDia(fim) + (fim <= inicio ? 24 * 60 : 0));
  const lanche = descontoLanche(new Date(2000, 0, 3, 0, minutosDoDia(inicio)), fimDia, cfg);
  const descontos = [
    duracaoAlmoco(cfg) && `${fmtDuracao(duracaoAlmoco(cfg))} de almoço`,
    lanche && `${fmtDuracao(lanche)} de lanche`,
  ].filter(Boolean).join(' e ');
  const almoco = descontos ? ` (já descontado ${descontos})` : '';
  const carga = Math.round(Number($('#cfg-carga').value) * 60);
  let texto = `Seus horários: ${fmtDuracao(diaria)} por dia${almoco} · ${fmtDuracao(diaria * dias)} na semana (${dias} dia(s)).`;
  if (carga > 0 && dias) {
    const esperado = Math.round(carga / dias);
    texto += ` Pela carga de ${fmtDuracao(carga)}, o esperado é ${fmtDuracao(esperado)} por dia de trabalho.`;
    if (esperado !== diaria) texto += ` Os horários somam ${fmtDuracao(diaria - esperado, true)} por dia em relação à carga.`;
  }
  $('#cfg-jornada').textContent = texto;
}

function renderizarFerias() {
  const anos = [...new Set(estado.ferias.map(f => f.ano))].sort((a, b) => b - a);
  const periodo = (ini, fim) => `${fmtData(ini)} a ${fmtData(fim)}`;
  $('#lista-ferias').innerHTML = anos.length ? anos.map(ano => {
    const { total, avisos } = avisosFerias(ano);
    const lista = estado.ferias.filter(f => f.ano === ano).sort((a, b) => a.oficialInicio.localeCompare(b.oficialInicio));
    return `
      <div class="grupo-dia">
        <h3>Férias de ${ano}<span>${total} de 30 dias</span></h3>
        <ul class="lista">${lista.map(f => {
          const corridos = f.realInicio ? diasCorridos(f.realInicio, f.realFim) : null;
          return `
          <li class="ocorrencia">
            <div>
              <span class="selo ferias">${f.dias} dia(s) de gozo</span>
              <p>Oficial: ${periodo(f.oficialInicio, f.oficialFim)}</p>
              <p>Real: ${f.realInicio
                ? `${periodo(f.realInicio, f.realFim)} · ${corridos} dia(s) corrido(s) · retorno em ${fmtData(somarDias(f.realFim, 1))}`
                : 'não informado (vale o oficial)'}</p>
              ${corridos !== null && corridos !== f.dias ? `<p class="txt-alerta">O período real tem ${corridos} dia(s); os dias de gozo são ${f.dias}.</p>` : ''}
              ${f.obs ? `<p>${esc(f.obs)}</p>` : ''}
            </div>
            <div class="registro-acoes">
              <button type="button" class="link" data-acao="editar-ferias" data-id="${f.id}">Editar</button>
              <button type="button" class="link perigo" data-acao="excluir-ferias" data-id="${f.id}">Excluir</button>
            </div>
          </li>`;
        }).join('')}
        </ul>
        ${avisos.map(a => `<p class="dica txt-alerta">${a}</p>`).join('')}
      </div>`;
  }).join('') : '<p class="vazio">Nenhuma férias cadastrada.</p>';
}

function renderizarTudo() {
  renderizarFerias();
  renderizarHoje();
  renderizarHistorico();
  renderizarRelatorio();
}

/* ============================== Início ============================== */

function iniciar() {
  const agora = new Date();
  $('#hist-mes').value = mesISO(agora);
  $('#rel-mes').value = mesISO(agora);
  $('#oc-data').value = dataISO(agora);
  preencherCamposRegistro(dataHoraLocal(agora), null);

  document.querySelectorAll('.abas button').forEach(b => b.addEventListener('click', () => abrirAba(b.dataset.aba)));
  $('#btn-bater').addEventListener('click', baterPonto);
  $('#form-registro').addEventListener('submit', salvarRegistro);
  $('#btn-cancelar-edicao').addEventListener('click', cancelarEdicao);
  $('#form-ocorrencia').addEventListener('submit', salvarOcorrencia);
  $('#form-ferias').addEventListener('submit', salvarFerias);
  $('#form-ferias').addEventListener('change', sugerirFerias);
  $('#btn-cancelar-ferias').addEventListener('click', cancelarEdicaoFerias);
  $('#fe-ano').value = agora.getFullYear();
  $('#form-config').addEventListener('submit', salvarConfig);
  $('#form-config').addEventListener('input', atualizarPreviaJornada);
  $('#hist-mes').addEventListener('change', renderizarHistorico);
  $('#rel-mes').addEventListener('change', renderizarRelatorio);
  $('#btn-imprimir').addEventListener('click', () => window.print());
  $('#btn-csv').addEventListener('click', exportarCSV);
  $('#btn-exportar').addEventListener('click', exportarBackup);
  $('#inp-importar').addEventListener('change', importarBackup);
  $('#btn-apagar').addEventListener('click', apagarTudo);

  document.addEventListener('click', evento => {
    const alvo = evento.target.closest('[data-acao], [data-ir]');
    if (!alvo) return;
    if (alvo.dataset.ir) return abrirAba(alvo.dataset.ir);
    const { acao, id } = alvo.dataset;
    if (acao === 'editar') iniciarEdicao(id);
    if (acao === 'excluir') excluirRegistro(id);
    if (acao === 'excluir-ocorrencia') excluirOcorrencia(id);
    if (acao === 'editar-ferias') iniciarEdicaoFerias(id);
    if (acao === 'excluir-ferias') excluirFerias(id);
  });

  // Pede ao navegador para não apagar o cache offline quando faltar espaço.
  navigator.storage?.persist?.().catch(() => {});

  renderizarConfig();
  renderizarTudo();
  renderizarRelogio();

  let ultimoDia = dataISO(agora);
  setInterval(() => {
    renderizarRelogio();
    const hoje = dataISO(new Date());
    if (hoje !== ultimoDia) { ultimoDia = hoje; renderizarTudo(); }
  }, 1000);
  setInterval(renderizarHoje, 30000);
}

/* ============================== Sessão ============================== */

// Ponte usada pelo auth.js: os dados só entram no app depois do login confirmado.
const MeuPonto = {
  iniciarSessao(dados, fnPersistir) {
    estado = normalizar(dados || {});
    persistir = fnPersistir;
    renderizarTudo();
    renderizarConfig();
    abrirAba(location.hash.slice(1) || (estado.config.definida ? 'hoje' : 'config'));
  },

  // Alteração vinda de outro aparelho ou aba.
  receberDados(dados) {
    estado = normalizar(dados || {});
    if (editandoId && !estado.registros.some(r => r.id === editandoId)) cancelarEdicao();
    if (editandoFeriasId && !estado.ferias.some(f => f.id === editandoFeriasId)) cancelarEdicaoFerias();
    renderizarTudo();
    renderizarConfig();
  },

  encerrarSessao() {
    persistir = null;
    estado = estadoPadrao();
    cancelarEdicao();
    cancelarEdicaoFerias();
    renderizarTudo();
    renderizarConfig();
  },

  obterEstado: () => estado,
  normalizar,
};

// O script fica no fim do <body>, então o HTML já está disponível aqui.
if (typeof window !== 'undefined') {
  window.MeuPonto = MeuPonto;
  iniciar();
}
