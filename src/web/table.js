(function () {
  'use strict';

  const RULES = window.GuandanRules;
  const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦' };
  const SUIT_EN = { S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' };
  const SUIT_ZH = { S: '黑桃', H: '红桃', C: '梅花', D: '方块' };
  const RANK_EN = {
    '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9', '10': '10',
    J: 'jack', Q: 'queen', K: 'king', A: 'ace',
  };
  const TEXT = {
    en: {
      yourTurn: 'Your turn', handOver: 'Hand over', matchOver: 'Match over', waiting: 'Waiting',
      pass: 'Pass', tribute: 'tribute', tributeRefused: 'Tribute refused',
      refusedReason: 'The givers hold both big jokers.',
      giveHighest: 'Give your highest card', return2to10: 'Return a card from 2 to 10',
      returnLowest: 'Return your lowest card', gaveYou: 'gave you', gave: 'gave',
      youReturned: 'You returned', returned: 'returned', givesTribute: 'give tribute',
      timeUp: 'Time is up', passed: 'passed', waitingLead: 'the table is waiting for',
      waitingLeadYou: 'the table is waiting for you to lead', gaveTribute: 'gave a tribute card',
      returnedCard: 'returned a card', you: 'you', partner: 'partner',
      next: 'next opponent', previous: 'previous opponent',
      cardsOne: '1 card', cardsMany: (n) => `${n} cards`, cardsZh: (n) => `${n}张`,
    },
    zh: {
      yourTurn: '轮到你出牌', handOver: '本局结束', matchOver: '比赛结束', waiting: '等待',
      pass: '过', tribute: '进贡', tributeRefused: '抗贡',
      refusedReason: '进贡者持有两张大王。',
      giveHighest: '请进贡最大的牌', return2to10: '请还一张2到10的牌',
      returnLowest: '请还最小的牌', gaveYou: '给了你', gave: '给了',
      youReturned: '你还了', returned: '还了', givesTribute: '进贡',
      timeUp: '时间到', passed: '过了', waitingLead: '牌桌在等待',
      waitingLeadYou: '牌桌在等你首出', gaveTribute: '进了一张贡牌',
      returnedCard: '还了一张牌', you: '我', partner: '对家',
      next: '下家', previous: '上家',
      cardsOne: '1张', cardsMany: (n) => `${n}张`, cardsZh: (n) => `${n}张`,
    },
  };

  const tableId = window.location.pathname.split('/').pop();
  const token = new URLSearchParams(window.location.search).get('token') || '';
  let state = null;
  let selected = new Set();
  let lastWarning = null;
  let warningKey = '';
  let warningShownAt = 0;
  let lastBeepAt = 0;
  let lastTribute = null;
  let tributeCompleteAt = null;
  let tributeSignature = '';
  let tributeHand = 0;
  let clockEnds = {};
  let socket = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;

  const $ = (id) => document.getElementById(id);
  const lang = () => (document.documentElement.lang === 'zh-CN' ? 'zh' : 'en');
  const tr = () => TEXT[lang()];

  function cardParts(code) {
    if (code === 'SJ') return { joker: 'small' };
    if (code === 'BJ') return { joker: 'big' };
    return { rank: code.slice(0, -1), suit: code.slice(-1) };
  }

  function cardName(code) {
    const parts = cardParts(code);
    if (parts.joker) {
      if (lang() === 'zh') return parts.joker === 'small' ? '小王' : '大王';
      return parts.joker === 'small' ? 'small joker' : 'big joker';
    }
    if (lang() === 'zh') return `${SUIT_ZH[parts.suit]}${parts.rank}`;
    return `${RANK_EN[parts.rank]} of ${SUIT_EN[parts.suit]}`;
  }

  function cardElement(code, className) {
    const parts = cardParts(code);
    const element = document.createElement(className === 'hand-card' ? 'button' : 'div');
    element.className = `card-face ${className || ''}`;
    if (className === 'hand-card') {
      element.type = 'button';
      element.setAttribute('aria-label', cardName(code));
      element.setAttribute('aria-pressed', 'false');
    } else {
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', cardName(code));
    }
    if (parts.joker) {
      element.classList.add('joker', parts.joker === 'small' ? 'small-joker' : 'big-joker');
      const word = document.createElement('span');
      word.className = 'joker-word';
      word.textContent = 'JOKER';
      const star = document.createElement('span');
      star.className = 'joker-star';
      star.textContent = '★';
      element.append(word, star);
    } else {
      if (parts.suit === 'H' || parts.suit === 'D') element.classList.add('red');
      const rank = document.createElement('span');
      rank.className = 'rank';
      rank.textContent = parts.rank;
      const suit = document.createElement('span');
      suit.className = 'suit';
      suit.textContent = SUIT_SYMBOL[parts.suit];
      element.append(rank, suit);
    }
    return element;
  }

  function relativeSeat(seat) {
    const rel = (seat - state.seat + 4) % 4;
    return rel;
  }

  function capitalize(text) {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }

  function seatName(seat) {
    const rel = relativeSeat(seat);
    const t = tr();
    if (rel === 0) return t.you;
    if (rel === 1) return t.next;
    if (rel === 2) return t.partner;
    return t.previous;
  }

  function formatCardsLeft(n) {
    if (lang() === 'zh') return `${n}张`;
    return n === 1 ? '1 card' : `${n} cards`;
  }

  function placeFor(seat) {
    let order = null;
    if (state.finished && state.finished.length > 0) order = state.finished;
    else if (!state.firstPlayDone && state.lastFinished) order = state.lastFinished;
    if (!order) return '';
    const index = order.indexOf(seat);
    if (index < 0) return '';
    if (lang() === 'zh') return ['头游', '二游', '三游', '末游'][index];
    return ['1st', '2nd', '3rd', '4th'][index];
  }

  function layoutCards(container, cards, className) {
    container.replaceChildren();
    if (cards.length === 0) return;
    const elements = cards.map((code) => cardElement(code, className));
    for (const element of elements) container.appendChild(element);
    const width = container.clientWidth;
    if (!width) return;
    const cardWidth = elements[0].getBoundingClientRect().width || 46;
    const gap = 3;
    let step = cardWidth + gap;
    if (elements.length > 1) {
      const fitStep = (width - cardWidth) / (elements.length - 1);
      const minStep = window.innerWidth <= 600 ? 16 : 28;
      step = Math.max(minStep, Math.min(step, fitStep));
    }
    elements.forEach((element, index) => {
      element.style.marginLeft = index === 0 ? '0' : `${step - cardWidth}px`;
    });
  }

  function receivedCodes() {
    const codes = new Set();
    if (!state.tribute || state.firstPlayDone) return codes;
    for (const exchange of state.tribute.exchanges) {
      if (exchange.to === state.seat && exchange.card) codes.add(exchange.card);
      if (exchange.from === state.seat && exchange.returned) codes.add(exchange.returned);
    }
    return codes;
  }

  function cardAllowed(code) {
    if (!state) return false;
    if (state.phase === 'tribute' && state.pending.includes(state.seat)) {
      return RULES.allowedTribute(state.hand, state.handLevel).includes(code);
    }
    if (state.phase === 'returnTribute' && state.pending.includes(state.seat)) {
      return RULES.allowedReturn(state.hand, state.handLevel).includes(code);
    }
    return true;
  }

  function handView() {
    const sorted = RULES.sortCards(state.hand, state.handLevel);
    const occurrences = new Map();
    return sorted.map((code) => {
      const occurrence = occurrences.get(code) || 0;
      occurrences.set(code, occurrence + 1);
      return { code, key: `${code}#${occurrence}` };
    });
  }

  function reconcileSelection() {
    const available = new Set(handView().map((item) => item.key));
    for (const key of [...selected]) if (!available.has(key)) selected.delete(key);
  }

  function renderHand() {
    const container = $('hand-cards');
    container.replaceChildren();
    const received = receivedCodes();
    const marked = new Set();
    for (const item of handView()) {
      const button = cardElement(item.code, 'hand-card');
      button.dataset.key = item.key;
      button.setAttribute('aria-pressed', selected.has(item.key) ? 'true' : 'false');
      button.disabled = !cardAllowed(item.code);
      if (received.has(item.code) && !marked.has(item.code)) {
        button.dataset.received = 'true';
        marked.add(item.code);
      }
      button.addEventListener('click', () => {
        if (button.disabled) return;
        if (selected.has(item.key)) selected.delete(item.key);
        else selected.add(item.key);
        renderHand();
      });
      container.appendChild(button);
    }
  }

  function renderSeats() {
    for (const area of ['you', 'partner', 'next', 'previous']) {
      const section = document.querySelector(`.seat[data-area="${area}"]`);
      const seat = (state.seat + { you: 0, next: 1, partner: 2, previous: 3 }[area]) % 4;
      section.querySelector('.seat-name').textContent = state.names ? state.names[seat] : '';
      section.querySelector('.seat-count').textContent = formatCardsLeft(state.cardsLeft[seat]);
      section.querySelector('.seat-place').textContent = placeFor(seat);
      const cardsContainer = section.querySelector('.seat-cards');
      cardsContainer.replaceChildren();
      const action = state.lastPlays[seat];
      let cards = [];
      if (!state.firstPlayDone && state.tribute) {
        for (const exchange of state.tribute.exchanges) {
          if (exchange.from === seat && exchange.card) cards.push(exchange.card);
          if (exchange.to === seat && exchange.returned) cards.push(exchange.returned);
        }
      }
      if (cards.length > 0) {
        layoutCards(cardsContainer, cards, 'seat-card');
      } else if (state.firstPlayDone && action === 'pass') {
        const pass = document.createElement('span');
        pass.className = 'seat-action';
        pass.textContent = tr().pass;
        cardsContainer.appendChild(pass);
      } else if (state.firstPlayDone && action && action !== 'pass') {
        layoutCards(cardsContainer, action.cards, 'seat-card');
      }
    }
  }

  function renderHud() {
    const t = tr();
    const turn = $('turn-status');
    turn.setAttribute('aria-label', lang() === 'zh' ? '回合' : 'turn');
    if (state.phase === 'play') {
      turn.textContent = state.turn === state.seat ? t.yourTurn : `${t.waiting}: ${seatName(state.turn)}`;
    } else if (state.phase === 'handOver') {
      turn.textContent = t.handOver;
    } else if (state.phase === 'matchOver') {
      turn.textContent = t.matchOver;
    } else if (state.phase === 'tribute' || state.phase === 'returnTribute') {
      turn.textContent = state.pending.includes(state.seat) ? t.yourTurn : `${t.waiting}: ${state.pending.map(seatName).join(', ')}`;
    } else {
      turn.textContent = t.waiting;
    }
    const myTeam = state.seat % 2;
    const otherTeam = 1 - myTeam;
    const levels = $('levels-status');
    levels.setAttribute('aria-label', lang() === 'zh' ? '级别' : 'levels');
    levels.textContent = lang() === 'zh'
      ? `我方：${state.levels[myTeam]}。对方：${state.levels[otherTeam]}。`
      : `Your team: ${state.levels[myTeam]}. Other team: ${state.levels[otherTeam]}.`;
    $('time-left').setAttribute('aria-label', lang() === 'zh' ? '剩余时间' : 'time left');
    $('tribute-status').setAttribute('aria-label', lang() === 'zh' ? '进贡' : 'tribute');
    document.querySelector('.hand-region').setAttribute('aria-label', lang() === 'zh' ? '我的手牌' : 'your hand');
    const labels = lang() === 'zh'
      ? { you: '我', partner: '对家', next: '下家', previous: '上家' }
      : { you: 'you', partner: 'partner', next: 'next opponent', previous: 'previous opponent' };
    for (const [area, label] of Object.entries(labels)) {
      document.querySelector(`.seat[data-area="${area}"]`).setAttribute('aria-label', label);
    }
  }

  function renderTimer() {
    const element = $('time-left');
    if (!state) {
      element.textContent = '';
      return;
    }
    let seat = null;
    if (state.phase === 'play') seat = state.turn;
    else if (state.phase === 'tribute' || state.phase === 'returnTribute') seat = state.pending[0] ?? null;
    if (seat === null || !state.timeLeft || !(seat in state.timeLeft)) {
      element.textContent = '';
      return;
    }
    const end = clockEnds[seat];
    const seconds = end === undefined ? state.timeLeft[seat] : Math.max(0, Math.ceil((end - Date.now()) / 1000));
    element.textContent = String(seconds);
  }

  function updateTribute(newState) {
    if (newState.tribute) {
      const signature = JSON.stringify(newState.tribute);
      if (newState.handNumber !== tributeHand) {
        tributeHand = newState.handNumber;
        tributeSignature = '';
        tributeCompleteAt = null;
        lastTribute = null;
      }
      if (signature !== tributeSignature) {
        tributeSignature = signature;
        lastTribute = newState.tribute;
      }
      const complete = newState.tribute.refused ||
        (newState.tribute.exchanges.length > 0 && newState.tribute.exchanges.every((exchange) => exchange.returned));
      if (complete && tributeCompleteAt === null) tributeCompleteAt = Date.now();
    }
    renderTribute();
  }

  function renderTribute() {
    const element = $('tribute-status');
    const visible = lastTribute && (tributeCompleteAt === null || Date.now() < tributeCompleteAt + 30000);
    if (!visible) {
      element.textContent = '';
      return;
    }
    const t = tr();
    if (lastTribute.refused) {
      element.textContent = `${t.tributeRefused}: ${t.refusedReason}`;
      return;
    }
    const parts = [];
    if (lastTribute.exchanges.length === 0) {
      const names = lastTribute.givers.map(seatName).join(lang() === 'zh' ? '、' : ' and ');
      if (state.lastFinished && lastTribute.givers.length === 1) {
        const to = seatName(state.lastFinished[0]);
        parts.push(lang() === 'zh' ? `${names}向${to}进贡。` : `${capitalize(names)} gives a tribute card to ${to}.`);
      } else if (state.lastFinished) {
        const first = seatName(state.lastFinished[0]);
        const second = seatName(state.lastFinished[1]);
        parts.push(lang() === 'zh'
          ? `${names}向${first}和${second}进贡。`
          : `${capitalize(names)} give tribute to ${first} and ${second}.`);
      } else {
        parts.push(`${names} ${t.givesTribute}`);
      }
    }
    for (const exchange of lastTribute.exchanges) {
      const from = seatName(exchange.from);
      const to = seatName(exchange.to);
      if (exchange.to === state.seat) {
        parts.push(lang() === 'zh'
          ? `${from}${t.gaveYou}${cardName(exchange.card)}。`
          : `${capitalize(from)} ${t.gaveYou} the ${cardName(exchange.card)}.`);
      } else {
        parts.push(lang() === 'zh'
          ? `${from}${t.gave}${to}${cardName(exchange.card)}。`
          : `${capitalize(from)} ${t.gave} ${to} the ${cardName(exchange.card)}.`);
      }
      if (exchange.returned) {
        parts.push(exchange.to === state.seat
          ? (lang() === 'zh' ? `${t.youReturned}${cardName(exchange.returned)}。` : `${t.youReturned} the ${cardName(exchange.returned)}.`)
          : (lang() === 'zh' ? `${to}${t.returned}${cardName(exchange.returned)}。` : `${capitalize(to)} ${t.returned} the ${cardName(exchange.returned)}.`));
      }
    }
    if (state.tribute && state.phase === 'tribute' && state.pending.includes(state.seat)) {
      parts.push(t.giveHighest);
    }
    if (state.tribute && state.phase === 'returnTribute' && state.pending.includes(state.seat)) {
      const allowed = RULES.allowedReturn(state.hand, state.handLevel);
      const hasLow = allowed.some((code) => code !== 'SJ' && code !== 'BJ' && Number(code.slice(0, -1)) <= 10);
      parts.push(hasLow ? t.return2to10 : t.returnLowest);
    }
    element.textContent = parts.join(' ');
  }

  function beep() {
    lastBeepAt = Date.now();
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.value = 0.08;
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.18);
      oscillator.onended = () => context.close();
    } catch (_) { /* sound is best effort */ }
  }

  function updateWarning(newState) {
    const timeout = newState.timeout;
    if (timeout) {
      const key = `${timeout.seat}:${timeout.action}`;
      if (key !== warningKey) {
        warningKey = key;
        warningShownAt = Date.now();
        lastWarning = { ...timeout };
        if (timeout.seat === newState.seat) beep();
      }
    } else if (warningKey && Date.now() - warningShownAt >= 3000) {
      warningKey = '';
      lastWarning = null;
    }
    renderWarning();
  }

  function warningText(timeout) {
    const t = tr();
    const name = seatName(timeout.seat);
    const prefix = lang() === 'zh' ? `${t.timeUp}：` : `${t.timeUp}: `;
    if (timeout.action === 'pass') return `${prefix}${name} ${t.passed}.`;
    if (timeout.action === 'tribute') return `${prefix}${name} ${t.gaveTribute}.`;
    if (timeout.action === 'returnTribute') return `${prefix}${name} ${t.returnedCard}.`;
    if (timeout.action === 'wait') {
      return timeout.seat === state.seat ? `${prefix}${t.waitingLeadYou}.` : `${prefix}${t.waitingLead} ${name}.`;
    }
    return prefix;
  }

  function renderWarning() {
    const element = $('warning');
    if (!lastWarning) {
      element.textContent = '';
      return;
    }
    if (warningKey && lastWarning.action === 'wait' && lastWarning.seat === state?.seat) {
      const interval = (state.clockSeconds || 30) * 1000;
      if (Date.now() - lastBeepAt >= interval) beep();
    }
    element.textContent = warningText(lastWarning);
  }

  function render() {
    if (!state) return;
    reconcileSelection();
    renderHud();
    renderSeats();
    renderHand();
    renderTribute();
    renderWarning();
    renderTimer();
  }

  function onState(message) {
    state = message;
    clockEnds = {};
    if (message.timeLeft) {
      for (const [seat, seconds] of Object.entries(message.timeLeft)) {
        clockEnds[seat] = Date.now() + Number(seconds) * 1000;
      }
    }
    updateWarning(message);
    updateTribute(message);
    render();
  }

  function send(message) {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function selectedCodes() {
    const view = handView();
    const byKey = new Map(view.map((item) => [item.key, item.code]));
    return [...selected].map((key) => byKey.get(key)).filter(Boolean);
  }

  function selectCards(codes) {
    const view = handView();
    const used = new Set();
    const next = new Set();
    for (const code of codes) {
      const item = view.find((candidate) => candidate.code === code && !used.has(candidate.key));
      if (!item) continue;
      used.add(item.key);
      next.add(item.key);
    }
    selected = next;
    renderHand();
  }

  function connect() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    socket = new WebSocket(`${protocol}://${window.location.host}/ws?token=${encodeURIComponent(token)}`);
    socket.addEventListener('open', () => {
      reconnectAttempts = 0;
    });
    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch (_) { return; }
      if (message.type === 'state') {
        reconnectAttempts = 0;
        onState(message);
      }
    });
    socket.addEventListener('close', () => {
      const base = Math.min(30000, 1000 * 2 ** reconnectAttempts);
      reconnectAttempts = Math.min(reconnectAttempts + 1, 6);
      const wait = Math.round(base * (0.5 + Math.random() * 0.5));
      reconnectTimer = setTimeout(connect, wait);
    });
  }

  $('play-button').addEventListener('click', () => {
    if (!state) return;
    const cards = selectedCodes();
    if (cards.length === 0) return;
    if (state.phase === 'tribute') send({ type: 'tribute', card: cards[0] });
    else if (state.phase === 'returnTribute') send({ type: 'returnTribute', card: cards[0] });
    else send({ type: 'play', cards });
  });
  $('pass-button').addEventListener('click', () => send({ type: 'pass' }));
  $('hint-button').addEventListener('click', () => {
    if (!state || state.phase !== 'play' || state.turn !== state.seat) return;
    const top = state.trick && state.trick.top;
    const candidate = top
      ? RULES.chooseFollow(state.hand, state.handLevel, state.topInfo)
      : RULES.chooseLead(state.hand, state.handLevel);
    if (candidate) selectCards(candidate.cards);
    else {
      selected.clear();
      renderHand();
    }
  });
  window.addEventListener('guandan:language', () => render());
  window.addEventListener('resize', () => render());
  setInterval(renderTimer, 250);
  setInterval(() => {
    if (warningKey && lastWarning && state?.timeout === null && Date.now() - warningShownAt >= 3000) {
      warningKey = '';
      lastWarning = null;
      renderWarning();
    }
    renderTribute();
  }, 500);
  connect();
})();