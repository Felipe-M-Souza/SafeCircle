import { ApiError } from "../lib/api";

/**
 * Textos de interface em Português do Brasil (pt-BR).
 *
 * Centralizamos as strings para evitar espalhá-las pelos componentes e para
 * preparar uma futura internacionalização (pt-BR / en-US / es) sem reescrever
 * o domínio.
 */
export const ptBR = {
  common: {
    appName: "SafeCircle",
    loading: "Carregando...",
    genericError: "Algo deu errado. Tente novamente.",
  },
  home: {
    tagline: "Sua rede de confiança para situações de emergência.",
    disclaimer:
      "O SafeCircle não substitui Polícia, SAMU, Corpo de Bombeiros ou outros serviços oficiais de emergência.",
  },
  // Design system v2: navegação inferior e telas-raiz das abas.
  tabs: {
    home: "Início",
    groups: "Grupos",
    sos: "SOS",
    activities: "Atividades",
    profile: "Perfil",
    sosHint: "Abre a Central de SOS. Não envia nenhum alerta.",
    navigationLabel: "Navegação principal",
  },
  homeV2: {
    quickActions: "Acesso rápido",
    newJourney: "Trajeto Seguro",
    newJourneyHint: "Avise quando chegar",
    newCheckin: "Check-in",
    newCheckinHint: "Confirme que está bem",
    ongoing: "Em andamento",
    nothingOngoing: "Nada em andamento agora.",
    seeAll: "Ver tudo",
  },
  sosCenter: {
    title: "Central de SOS",
    subtitle: "Peça ajuda ao seu grupo e acompanhe os alertas.",
    activeAlerts: "Alertas ativos",
    states:
      "Em cada alerta você vê se o grupo foi avisado, se a entrega falhou ou se ninguém pôde receber.",
  },
  activities: {
    title: "Atividades",
    subtitle: "Trajetos e check-ins em andamento e o histórico dos seus grupos.",
    history: "Histórico",
    historyEmpty: "Entre em um grupo para ver o histórico.",
    groupJourneys: "Trajetos",
    groupCheckins: "Check-ins",
  },
  groupsTab: {
    invitations: "Convites recebidos",
    invitationsHint: (count: number) =>
      count === 0
        ? "Nenhum convite pendente"
        : count === 1
          ? "1 convite pendente"
          : `${count} convites pendentes`,
    myGroups: "Meus grupos",
  },
  profileV2: {
    title: "Perfil",
    account: "Minha conta",
    safety: "Preferências de segurança",
    safetyNote:
      "Preferências e consentimentos desta conta. Recursos ainda em homologação podem não aparecer.",
    privacy: "Privacidade e conta",
    discreetSos: "SOS discreto",
    discreetSosDescription: "Gesto para pedir ajuda sem chamar atenção",
    deviceStatus: "Bateria e conexão",
    deviceStatusDescription: "Compartilhar durante SOS e trajetos",
    notifications: "Notificações",
    safePlaces: "Locais Seguros",
    safePlacesDescription: "Lugares para avisar a chegada",
    permissions: "Permissões do aparelho",
    permissionsDescription: "Localização, notificações e câmera",
    privacyPolicy: "Política de privacidade",
    dataCopy: "Solicitar cópia dos meus dados",
    dataCopyDescription: "Pedido por e-mail, como na política",
    dataCopySubject: "SafeCircle - pedido de cópia dos dados",
    signOut: "Sair",
    deleteAccount: "Excluir minha conta",
    version: "Versão do aplicativo",
  },
  splash: {
    restoringSession: "Restaurando sua sessão...",
  },
  login: {
    title: "Entre na sua conta",
    email: "E-mail",
    password: "Senha",
    submit: "Entrar",
    noAccountQuestion: "Ainda não possui uma conta?",
    goToRegister: "Criar conta",
    submitting: "Entrando...",
  },
  register: {
    title: "Crie sua conta",
    name: "Nome",
    email: "E-mail",
    password: "Senha",
    confirmPassword: "Confirmar senha",
    submit: "Criar conta",
    hasAccountQuestion: "Já possui uma conta?",
    goToLogin: "Entrar",
    submitting: "Criando conta...",
    passwordsMatch: "As senhas coincidem.",
    passwordsDiffer: "As senhas ainda não coincidem.",
    // Público-alvo 18+ (missão 05.05.1): autodeclaração, sem data de
    // nascimento nem documentos.
    legalNotice:
      "O SafeCircle é para maiores de 18 anos. Ao criar a conta, você declara ter 18 anos ou mais e concorda com os",
    termsLink: "Termos de uso",
    legalAnd: "e a",
    privacyLink: "Política de privacidade",
  },
  passwordField: {
    show: "Mostrar senha",
    hide: "Ocultar senha",
    hint: (field: string) => `Campo ${field}`,
  },
  authenticatedHome: {
    greeting: (name: string) => `Olá, ${name}.`,
    subtitle: "Sua rede de confiança",
    myGroups: "Meus grupos",
    myProfile: "Meu perfil",
    safePlaces: "Locais Seguros",
    receivedInvitations: "Convites recebidos",
    pendingInvitations: (count: number) =>
      count === 1 ? "1 convite pendente" : `${count} convites pendentes`,
    logout: "Sair",
    // Phase 3 — Alerta de Emergência
    selectedGroup: "Grupo selecionado",
    chooseGroupHint: "Toque em um grupo para selecioná-lo.",
    loadingGroups: "Carregando seus grupos...",
    noGroups: "Você precisa participar de um grupo de confiança antes de criar um alerta.",
    goToGroups: "Ver meus grupos",
    activeAlerts: "Alertas ativos",
    ownActiveAlert: "Você tem um alerta ativo neste grupo.",
    viewAlert: "Ver alerta",
    discreetSos: "SOS discreto",
    deviceStatus: "Bateria e conexão",
  },
  // SOS discreto v1 (ADR 0018). "Discreto" = menos elementos visuais no
  // aparelho de quem pede ajuda; o grupo recebe a emergência normalmente.
  // Nunca dizer "invisível" nem "silencioso".
  discreetSos: {
    title: "SOS discreto",
    intro: "Permite pedir ajuda com menos elementos visuais na tela.",
    whenTriggered: "Quando acionado:",
    bulletGroup: "seu grupo receberá o alerta normalmente;",
    bulletLocation: "sua localização poderá ser compartilhada conforme as regras atuais;",
    bulletScreen: "o aplicativo evitará exibir uma tela chamativa de emergência.",
    howItWorksTitle: "Como funciona",
    howItWorks:
      "Na tela inicial aparece uma área discreta. Mantenha pressionado por cerca de 2 segundos. Depois disso, por 3 segundos, você ainda pode tocar em Cancelar. Se não cancelar, o pedido é enviado ao grupo selecionado.",
    limitsNote:
      "O SOS discreto não esconde a emergência do seu grupo. Se você ligar a localização ao vivo, o Android continua mostrando a notificação fixa do sistema.",
    statusLabel: "Status",
    statusOn: "Ativado",
    statusOff: "Desativado",
    enable: "ATIVAR",
    disable: "DESATIVAR",
    enabledMessage: "SOS discreto ativado neste aparelho.",
    disabledMessage: "SOS discreto desativado neste aparelho.",
    saveError: "Não foi possível salvar a configuração. Tente novamente.",
    practiceTitle: "Teste do gesto",
    practiceIntro: "Treine o gesto sem enviar nada. Nenhum alerta é criado e ninguém é avisado.",
    practiceStart: "TESTAR ACIONAMENTO",
    practiceDone: "Teste concluído. Nada foi enviado.",
    // Área discreta da Home e textos do envio.
    triggerLabel: "Acesso rápido",
    triggerHint: "Mantenha pressionado.",
    triggerAccessibilityLabel: "SOS discreto",
    triggerAccessibilityHint:
      "Mantenha pressionado por dois segundos para pedir ajuda ao grupo com menos elementos na tela.",
    practiceAccessibilityLabel: "Testar gesto do SOS discreto",
    practiceAccessibilityHint:
      "Mantenha pressionado por dois segundos. É só um teste: nada será enviado.",
    sending: "Enviando...",
    cancel: "Cancelar",
    cancelled: "Envio cancelado.",
    sent: "Solicitação enviada.",
    failedNetwork: "Não foi possível enviar. Verifique a conexão e tente novamente.",
    failedAlreadyActive: "Já existe uma solicitação ativa neste grupo.",
    failed: "Não foi possível enviar. Tente novamente.",
    retry: "Tentar novamente",
    activeRequest: "Solicitação em andamento.",
    viewDetails: "Ver detalhes",
    detailsBadge: "Acionado em modo discreto",
    listBadge: "Modo discreto",
  },
  // Missão 05.02: atalhos do SOS discreto (só abrem o fluxo; nunca enviam sozinhos).
  discreetShortcuts: {
    groupTitle: "Grupo de emergência",
    groupHint:
      "Usado quando você abre o SOS discreto por um atalho. Você ainda pode trocar antes de enviar.",
    groupFirst: "Primeiro grupo da lista",
    groupsLoadError: "Não foi possível carregar seus grupos.",
    methodsTitle: "Formas de abrir o SOS discreto",
    methodsIntro:
      "Os atalhos só ABREM o SOS discreto. O pedido continua exigindo o gesto de 2 segundos e pode ser cancelado por 3 segundos. Nenhum atalho liga para a emergência.",
    shortcutsToggleOn: "DESATIVAR ATALHOS",
    shortcutsToggleOff: "ATIVAR ATALHOS",
    shortcutsNeedDiscreet: "Ative o SOS discreto acima para usar os atalhos.",
    shortcutsUnavailable:
      "Atalhos do sistema indisponíveis neste aparelho ou nesta versão do app. O acionamento dentro do app continua funcionando.",
    shortcutsEnabledMessage: "Atalhos ativados neste aparelho.",
    shortcutsDisabledMessage: "Atalhos desativados. Nenhum atalho abre mais o SOS discreto.",
    statusAvailable: "Disponível",
    statusOn: "Ativado",
    statusOff: "Desativado",
    statusAdded: "Adicionado",
    statusNotAdded: "Não adicionado",
    statusUnknown: "Não confirmado",
    statusUnsupported: "Indisponível neste aparelho",
    inAppTitle: "Dentro do app",
    inAppBody: "Área discreta na Início e na Central de SOS. Sempre disponível.",
    tileTitle: "Configurações rápidas",
    tileBody:
      "Puxe a barra do topo e toque no bloco “SafeCircle”. Com o aparelho bloqueado, o Android pede o desbloqueio antes de abrir o app.",
    tileAdd: "ADICIONAR ÀS CONFIGURAÇÕES RÁPIDAS",
    tileManual:
      "Para adicionar: puxe a barra do topo duas vezes, toque no lápis (Editar) e arraste o bloco “SafeCircle”.",
    tileResult: {
      added: "Bloco adicionado.",
      already: "O bloco já estava adicionado.",
      declined: "O bloco não foi adicionado.",
      unsupported: "Este Android não oferece o pedido automático. Siga as instruções acima.",
      error: "Não foi possível pedir ao sistema. Siga as instruções acima.",
    },
    iconTitle: "Atalho no ícone do app",
    iconBody:
      "Toque e segure o ícone do SafeCircle e escolha “Atalho rápido”. Também é possível fixá-lo na tela inicial.",
    iconPin: "FIXAR NA TELA INICIAL",
    iconPinRequested: "Confirme na janela do sistema para fixar o atalho.",
    iconPinUnsupported: "A tela inicial deste aparelho não aceita atalhos fixados.",
    sideKeyTitle: "Botão lateral (Samsung)",
    sideKeyBody:
      "Cria a entrada “Atalho SafeCircle” na lista de apps. Depois, em Configurações › Recursos avançados › Botão lateral › Pressionar duas vezes › Abrir app, escolha “Atalho SafeCircle”.",
    sideKeyLimits:
      "O botão lateral só abre o app; o pedido continua exigindo o gesto. Com o aparelho bloqueado, a Samsung pode pedir o desbloqueio primeiro. Disponibilidade varia por modelo e versão da One UI.",
    sideKeyEnable: "CRIAR ENTRADA “ATALHO SAFECIRCLE”",
    sideKeyDisable: "REMOVER ENTRADA",
    trainingTitle: "Modo de treinamento",
    trainingBody:
      "Enquanto estiver ligado, os atalhos abrem o SOS discreto em treino: o gesto e a contagem funcionam, mas nada é enviado e ninguém é avisado.",
    trainingOn: "DESLIGAR TREINAMENTO",
    trainingOff: "LIGAR TREINAMENTO",
    trainingBanner: "Modo de treinamento: nada será enviado.",
    prefsLoadError:
      "Não foi possível ler as preferências do atalho. Por segurança, o SOS discreto não será enviado por aqui; use o SOS normal acima ou abra o atalho de novo.",
    saveError: "Não foi possível salvar. A configuração anterior continua valendo.",
    prefsReadError:
      "Não foi possível ler o grupo de emergência e o modo de treinamento salvos. Confira e salve de novo.",
    disabledFromShortcut:
      "O SOS discreto está desativado. Ative em Perfil › Preferências de segurança › SOS discreto.",
    openSettings: "Abrir configuração",
  },
  sos: {
    holdLabel: "SEGURE PARA PEDIR AJUDA",
    holdHint: "Mantenha pressionado para ativar.",
    accessibilityLabel: "Pedir ajuda ao grupo de confiança",
    accessibilityHint: "Mantenha pressionado por dois segundos para ativar o alerta de emergência.",
    locating: "Obtendo sua localização...",
    activating: "Ativando alerta...",
    // Texto exibido pelo sistema ao pedir permissão de localização (app.json).
    locationPermissionRationale:
      "O SafeCircle pode usar sua localização durante um alerta para ajudar seu grupo de confiança a encontrar você.",
  },
  notifications: {
    title: "Notificações",
    description: "Receba alertas quando alguém do seu grupo pedir ajuda.",
    statusLabel: "Status",
    statusEnabled: "Ativadas",
    statusDisabled: "Desativadas",
    promptTitle: "Ative as notificações",
    promptBody:
      "O SafeCircle usa notificações para avisar quando alguém do seu grupo de confiança pedir ajuda.",
    enable: "Ativar notificações",
    notNow: "Agora não",
    deniedTitle: "Notificações desativadas",
    deniedBody: "Sem notificações, você só verá os alertas ao abrir o SafeCircle.",
    tryAgain: "Tentar novamente",
    blockedBody: "Ative as notificações nas configurações do aparelho para receber alertas.",
    openSettings: "Abrir configurações",
    unavailable: "Notificações push não estão disponíveis nesta plataforma.",
    // Permissão concedida não basta: o aparelho também precisa se cadastrar no
    // servidor. Quando isso falha, dizer "Ativadas" é mentira, e numa função de
    // emergência a pessoa só descobriria na hora em que precisasse.
    failedTitle: "Notificações não estão funcionando",
    failedTokenBody:
      "A permissão está concedida, mas este aparelho não conseguiu se registrar para receber avisos. Você não será notificado quando alguém do seu grupo pedir ajuda.",
    failedApiBody:
      "A permissão está concedida, mas não foi possível falar com o servidor para registrar este aparelho. Verifique sua conexão.",
    failedDetailLabel: "Detalhe técnico, para o suporte",
  },
  acknowledgements: {
    sectionTitle: "Respostas do grupo",
    empty: "Nenhuma resposta do grupo ainda.",
    seen: "VI O ALERTA",
    goingToHelp: "ESTOU INDO AJUDAR",
    emergencyContacted: "ACIONEI EMERGÊNCIA",
    yourResponse: "Sua resposta",
    safetyNote:
      "Evite confronto direto. Em risco imediato, acione os serviços oficiais de emergência.",
    closedNote: "O alerta foi encerrado. Novas respostas não são aceitas.",
    // ADR 0019: o "visto" automático ao abrir a tela não é confirmação.
    openedOnly: "Abriu o alerta",
    types: {
      SEEN: "Viu o alerta",
      ACKNOWLEDGED: "Confirmou o alerta",
      GOING_TO_HELP: "Está indo ajudar",
      EMERGENCY_SERVICES_CONTACTED: "Acionou serviço de emergência",
    } as Record<string, string>,
  },
  // Escalonamento automático de SOS (ADR 0019). Nunca prometer entrega,
  // leitura ou atendimento: "solicitado" é o máximo que o servidor sabe.
  escalation: {
    sectionTitle: "Acompanhamento do alerta",
    // Três níveis distintos: na fila → repassado ao serviço → confirmação humana.
    waiting: "Aguardando confirmação de um membro do grupo.",
    queued: "Aguardando confirmação. Um reforço de notificação está na fila de envio.",
    dispatched: (count: number) =>
      count === 1
        ? "Aguardando confirmação. 1 reforço repassado ao serviço de notificações."
        : `Aguardando confirmação. ${count} reforços repassados ao serviço de notificações.`,
    queuedExtra: "Outro reforço está na fila de envio.",
    confirmed: (name: string, time: string) => `Confirmação recebida de ${name} às ${time}.`,
    stopped: "Reforços automáticos encerrados.",
    closed: "Alerta encerrado. Reforços automáticos interrompidos.",
    lastDispatched: (time: string) => `Último repasse às ${time}.`,
    note: "Repassar ao serviço de notificações não garante que a notificação foi entregue, vista ou atendida. Só a resposta de um membro confirma.",
  },
  // Status de Bateria e Conectividade v1 (ADR 0020). Nunca afirmar que o
  // aparelho desligou, que a bateria acabou ou que a pessoa está em perigo, e
  // nunca usar "OFFLINE" para o aparelho de outra pessoa.
  deviceStatus: {
    // Configuração (consentimento prévio)
    settingsTitle: "Bateria e conexão",
    settingsIntro:
      "Permite que seu grupo de confiança veja o nível de bateria do seu celular e quando o SafeCircle recebeu notícias dele pela última vez, durante um SOS ou um Trajeto Seguro.",
    whatIsSentTitle: "O que é enviado",
    whatIsSent: [
      "Nível de bateria (0 a 100%), quando o sistema informa.",
      "Se o celular está carregando.",
      "O horário em que o SafeCircle recebeu a última atualização.",
    ],
    whatIsNotSent:
      "Não enviamos nome da rede Wi-Fi, operadora, endereço IP, identificadores do aparelho nem histórico de bateria. Nenhuma permissão nova é pedida.",
    whoSeesTitle: "Quem vê",
    whoSees:
      "Somente os membros atuais do grupo da atividade, enquanto ela estiver aberta. Ao encerrar o SOS ou o trajeto, a informação é apagada. Sem atualização por 24 horas, ela também é apagada.",
    whenTitle: "Quando é enviado",
    when: "A cada 30 segundos com o app aberto. Com a tela bloqueada, só enquanto a localização ao vivo estiver ligada; sem ela, o envio para até você voltar ao app. Você pode parar a qualquer momento na tela da atividade.",
    discreetNote:
      "No SOS discreto o compartilhamento começa sozinho, sem nenhuma tela ou pergunta durante o gesto, e nada muda na sua tela.",
    trainingNote: "O teste do gesto do SOS discreto nunca envia bateria nem conexão.",
    statusLabel: "Compartilhamento automático",
    statusOn: "ativado",
    statusOff: "desativado",
    enable: "ATIVAR",
    disable: "DESATIVAR",
    enabledMessage:
      "Ativado. Nos próximos SOS e Trajetos Seguros seu grupo verá a bateria e a última comunicação deste celular.",
    disabledMessage:
      "Desativado. Os compartilhamentos em andamento neste celular foram interrompidos.",
    disabledPendingMessage:
      "Desativado neste celular, que já parou de enviar. Sem conexão agora: o SafeCircle confirma a interrupção para o grupo assim que a conexão voltar, mesmo se o app for fechado.",
    saveError: "Não foi possível salvar. Tente novamente.",
    disableNotSavedError:
      "Desativado e interrompido agora, mas não foi possível salvar a escolha neste celular. Se o app for fechado, ela pode voltar: confira esta tela ao abrir o app de novo.",

    // Seção da atividade
    sectionTitle: "Bateria e conexão",
    unavailable: "Informações indisponíveis.",
    stopped: "Compartilhamento de bateria encerrado.",
    battery: (level: number) => `Bateria: ${level}%`,
    batteryLow: (level: number) => `Bateria baixa: ${level}%`,
    batteryCritical: (level: number) => `Bateria crítica: ${level}%`,
    lastReported: (level: number) => `Última bateria informada: ${level}%`,
    levelUnknown: "Nível de bateria não informado pelo aparelho.",
    charging: "Carregando",
    full: "Carga completa",
    notCharging: "Não está carregando",
    recentAgo: (seconds: number) =>
      seconds < 5
        ? "Última comunicação agora há pouco."
        : seconds < 60
          ? `Última comunicação há ${seconds} segundos.`
          : `Última comunicação há ${Math.floor(seconds / 60)} min.`,
    staleTitle: "Sem atualização recente.",
    staleAt: (time: string) => `Última comunicação às ${time}.`,
    staleExplanation:
      "Isso pode acontecer por falta de conexão, economia de energia do sistema, app fechado ou instabilidade no SafeCircle. Não significa necessariamente que o celular está sem internet, que desligou ou que algo aconteceu.",
    notSafetyConfirmation:
      "Bateria e comunicação recentes não confirmam que a pessoa está em segurança.",
    lastLocation: (time: string) => `Última localização registrada às ${time}.`,
    viewerOffline:
      "Este aparelho está sem conexão com o SafeCircle. As informações acima podem estar desatualizadas.",
    batteryA11y: (level: number) => `Nível de bateria ${level} por cento`,
    // Dono
    ownerSharing: "Seu grupo está vendo a bateria e a última comunicação deste celular.",
    // Trajeto multigrupos (ADR 0021): nomeia quem vê.
    ownerSharingGroups: (names: string[]) =>
      `Os grupos ${names.join(", ")} estão vendo a bateria e a última comunicação deste celular.`,
    ownerOfferGroups: (names: string[]) =>
      `Compartilhe a bateria e o horário da última comunicação deste celular com os grupos ${names.join(", ")} enquanto este trajeto estiver aberto.`,
    ownerDegraded: "Não foi possível enviar a última atualização. O app tenta de novo sozinho.",
    ownerOffer:
      "Compartilhe a bateria e o horário da última comunicação deste celular com o grupo enquanto esta atividade estiver aberta.",
    ownerStart: "COMPARTILHAR BATERIA E CONEXÃO",
    ownerStop: "PARAR DE COMPARTILHAR BATERIA",
    ownerOtherDevice: "Outro celular seu está compartilhando a bateria nesta atividade.",
    ownerUseThisDevice: "USAR ESTE CELULAR",
    ownerUnsupported: "Este recurso não está disponível no momento.",
    ownerRevocationNotDurable:
      "Não foi possível guardar a interrupção neste celular. Se possível, mantenha o app aberto até a conexão voltar para o grupo ser avisado.",
    ownerRevocationPending:
      "Este celular parou de enviar. A confirmação para o grupo depende da volta da conexão; até lá o grupo pode ver a última informação enviada.",
  },
  realtime: {
    reconnecting: "Reconectando às atualizações em tempo real...",
  },
  errorBoundary: {
    title: "Algo deu errado",
    body: "Não foi possível exibir esta tela.",
    retry: "TENTAR NOVAMENTE",
    // Código curto para o suporte localizar a ocorrência nos logs do servidor.
    supportCode: (code: string) => `Código de suporte: ${code}`,
  },
  checkins: {
    sectionTitle: "Check-in de segurança",
    intro: "Avise seu grupo que você pretende confirmar que está bem até um determinado horário.",
    start: "INICIAR CHECK-IN",
    activeTitle: "Check-in ativo",
    overdueTitle: "Check-in não confirmado",
    // Contador zerou, mas o servidor ainda não confirmou o vencimento: nunca
    // "ativo" e nunca "seguro" — só o estado intermediário honesto.
    deadlineReachedTitle: "Prazo atingido",
    confirmBy: (time: string) => `Confirme até ${time}`,
    remaining: (totalSeconds: number) => {
      if (totalSeconds <= 0) return "Prazo encerrado. Aguardando confirmação do servidor...";
      if (totalSeconds < 60) return `Faltam ${totalSeconds} s`;
      const minutes = Math.ceil(totalSeconds / 60);
      return minutes === 1 ? "Falta 1 min" : `Faltam ${minutes} min`;
    },
    imOk: "ESTOU BEM",
    cancel: "CANCELAR CHECK-IN",
    confirmCancelMessage: "Cancelar este check-in? Seu grupo não será avisado.",
    confirmCancel: "Sim, cancelar",
    keep: "Manter check-in",
    viewDetails: "Ver check-in",
    viewGroupCheckins: "Check-ins do grupo",
    newTitle: "Novo check-in",
    groupLabel: "Grupo",
    durationLabel: "Quero confirmar que estou bem em:",
    durations: {
      15: "15 minutos",
      30: "30 minutos",
      60: "1 hora",
      120: "2 horas",
    } as Record<number, string>,
    customDuration: "Personalizado",
    customMinutesLabel: "Minutos (entre 5 e 1440)",
    customMinutesInvalid: "Informe um prazo entre 5 minutos e 24 horas.",
    warning: (time: string, groupName: string) =>
      `Se você não confirmar até cerca de ${time}, os membros do grupo ${groupName} serão avisados.`,
    estimateNote: "Horário estimado: o prazo começa a contar quando o check-in é criado.",
    noGroups: "Você precisa participar de um grupo de confiança antes de iniciar um check-in.",
    creating: "Iniciando...",
    detailsTitle: "Check-in",
    statusLabels: {
      ACTIVE: "Aguardando confirmação",
      SAFE: "Confirmou que está bem",
      OVERDUE: "O prazo venceu sem confirmação",
      CANCELLED: "Check-in cancelado",
    } as Record<string, string>,
    user: "Quem",
    group: "Grupo",
    status: "Status",
    createdAt: "Criado às",
    dueAt: "Prazo",
    confirmedAt: "Confirmado às",
    cancelledAt: "Cancelado às",
    overdueAt: "Vencido às",
    ownerOverdue: "Seu check-in venceu sem confirmação.",
    ownerOverdueAction: "Confirme quando estiver em segurança.",
    // Nome vazio (conta excluída, perfil incompleto) não pode virar
    // "O prazo de  venceu sem confirmação.".
    memberOverdue: (name: string) => {
      const who = name.trim();
      return who
        ? `O prazo de ${who} venceu sem confirmação.`
        : "O prazo do check-in venceu sem confirmação.";
    },
    memberOverdueNote: "Isso não confirma uma emergência. Tente entrar em contato de forma segura.",
    memberOverdueGuidance:
      "Se houver indícios de risco imediato, considere acionar os serviços oficiais de emergência.",
    safeFeedback: "Você confirmou que está bem. Seu grupo foi atualizado.",
    cancelledFeedback: "Check-in cancelado.",
    groupListTitle: (groupName: string) => `Check-ins de ${groupName}`,
    groupListEmpty: "Nenhum check-in neste grupo.",
    loadError: "Não foi possível carregar os check-ins.",
  },
  journeys: {
    sectionTitle: "Trajeto seguro",
    intro: "Compartilhe com seu grupo que você está a caminho e confirme quando chegar.",
    start: "INICIAR TRAJETO",
    activeTitle: "Trajeto em andamento",
    overdueTitle: "Trajeto não confirmado",
    // Contador zerou, mas o servidor ainda não confirmou o vencimento: nunca
    // "em andamento" e nunca "chegou" — só o estado intermediário honesto.
    deadlineReachedTitle: "Horário de chegada atingido",
    destination: (label: string) => `Destino: ${label}`,
    noDestination: "Sem destino informado",
    expectedArrival: (time: string) => `Chegada prevista: ${time}`,
    remaining: (totalSeconds: number) => {
      if (totalSeconds <= 0) return "Prazo encerrado. Aguardando confirmação do servidor...";
      if (totalSeconds < 60) return `Faltam ${totalSeconds} s`;
      const minutes = Math.ceil(totalSeconds / 60);
      return minutes === 1 ? "Falta 1 min" : `Faltam ${minutes} min`;
    },
    arrived: "CHEGUEI EM SEGURANÇA",
    cancel: "CANCELAR TRAJETO",
    confirmCancelMessage: "Cancelar este trajeto? Seu grupo não será avisado da chegada.",
    confirmCancel: "Sim, cancelar",
    keep: "Manter trajeto",
    viewDetails: "Ver trajeto",
    viewGroupJourneys: "Trajetos do grupo",
    newTitle: "Novo trajeto seguro",
    groupLabel: "Grupo",
    // Trajeto multigrupos (ADR 0021).
    groupsLabel: "Grupos",
    groupsHint: (max: number) =>
      `Escolha um ou mais grupos (até ${max}). Todos acompanham o mesmo trajeto.`,
    chooseGroup: "Escolha pelo menos um grupo.",
    groupsLimit: (max: number) => `Você pode escolher até ${max} grupos.`,
    confirmGroups: (names: string[]) =>
      names.length === 1 ? `Grupo: ${names[0]}` : `Grupos: ${names.join(", ")}`,
    destinationLabel: "Destino (opcional)",
    destinationPlaceholder: "Ex.: Casa, Trabalho, Rodoviária",
    // Locais Seguros v1 — escolha do destino.
    destinationKindLabel: "Destino",
    destinationKinds: {
      NONE: "Nenhum",
      SAFE_PLACE: "Local Seguro",
      TEXT: "Texto livre",
    } as Record<string, string>,
    destinationTextLabel: "Destino",
    safePlacesLoading: "Carregando seus Locais Seguros...",
    safePlacesEmpty: "Você ainda não tem Locais Seguros.",
    safePlacesLoadError: "Não foi possível carregar seus Locais Seguros.",
    createSafePlace: "Cadastrar Local Seguro",
    chooseSafePlace: "Escolha um Local Seguro.",
    safePlaceOption: (name: string, radius: number) => `${name} · ${radius} m`,
    safePlaceHint:
      "Quando você entrar na área do destino, seu grupo verá que você chegou perto. A chegada só é confirmada quando você tocar em CHEGUEI EM SEGURANÇA.",
    safePlaceNeedsLocation:
      "Para detectar a entrada na área, ative o compartilhamento de localização durante o trajeto.",
    confirmDestination: (label: string) => `Destino: ${label}`,
    confirmArea: (radius: number) => `Área de chegada: ${radius} m`,
    arrivalLabel: "Chegada prevista",
    durations: {
      30: "30 minutos",
      60: "1 hora",
      120: "2 horas",
    } as Record<number, string>,
    customDuration: "Personalizado",
    customMinutesLabel: "Minutos (entre 10 e 1440)",
    customMinutesInvalid: "Informe um prazo entre 10 minutos e 24 horas.",
    shareLocationLabel: "Compartilhar localização durante o trajeto",
    shareLocationHint:
      "Os membros deste grupo poderão acompanhar sua posição enquanto o trajeto estiver ativo.",
    shareLocationHintMany:
      "Os membros dos grupos escolhidos poderão acompanhar sua posição enquanto o trajeto estiver ativo.",
    confirmTitle: "Iniciar trajeto seguro?",
    confirmBody: (time: string) =>
      `Seu grupo será avisado se você não confirmar a chegada até cerca de ${time}.`,
    confirmBodyMany: (time: string) =>
      `Os grupos escolhidos serão avisados se você não confirmar a chegada até cerca de ${time}.`,
    estimateNote: "Horário estimado: o prazo começa a contar quando o trajeto é criado.",
    confirmSharingOn: "Compartilhamento de localização: Ativado",
    confirmSharingOff: "Compartilhamento de localização: Desativado",
    confirmStart: "Iniciar",
    confirmCancelStart: "Cancelar",
    creating: "Iniciando...",
    noGroups: "Você precisa participar de um grupo de confiança antes de iniciar um trajeto.",
    detailsTitle: "Trajeto",
    statusLabels: {
      ACTIVE: "A caminho",
      ARRIVED: "Chegada confirmada com segurança.",
      OVERDUE: "Chegada não confirmada",
      CANCELLED: "Trajeto cancelado.",
    } as Record<string, string>,
    user: "Quem",
    group: "Grupo",
    destinationRow: "Destino",
    groupsRow: "Grupos",
    // Trajeto multigrupos (ADR 0021): parar de compartilhar com um grupo.
    sharedWithTitle: "Compartilhado com",
    sharedWithHint:
      "Você pode parar de compartilhar com um grupo. Os outros continuam acompanhando o mesmo trajeto.",
    stopSharingWith: (name: string) => `Parar de compartilhar com ${name}`,
    confirmStopSharing: (name: string) =>
      `Parar de compartilhar este trajeto com ${name}? As pessoas desse grupo deixam de ver o trajeto e a localização. Os outros grupos continuam acompanhando.`,
    confirmStopSharingYes: "Sim, parar",
    keepSharing: "Continuar compartilhando",
    stopSharingFeedback: (name: string) => `O trajeto não é mais compartilhado com ${name}.`,
    lastGroupHint: "Este é o último grupo. Para parar de compartilhar, cancele o trajeto.",
    noGroupsCancelled:
      "O trajeto foi encerrado porque não está mais compartilhado com nenhum grupo (você saiu ou foi removido do grupo).",
    notAvailable:
      "Este trajeto não está disponível para você. Ele pode ter deixado de ser compartilhado com o seu grupo.",
    areaRow: "Área de chegada",
    areaValue: (radius: number) => `${radius} m`,
    areaEnteredAt: "Entrou na área às",
    // Entrar na área NÃO é chegada confirmada: nunca dizer "chegou em segurança".
    ownerAreaEntered: "Você entrou na área do destino. Confirme quando estiver em segurança.",
    memberAreaEntered: (name: string) => {
      const who = name.trim();
      return who
        ? `${who} entrou na área do destino. A confirmação de segurança ainda está pendente.`
        : "A pessoa entrou na área do destino. A confirmação de segurança ainda está pendente.";
    },
    startedAt: "Início",
    moreDetails: "Mais detalhes",
    // --- Trajeto Seguro 2.0 (missão 05.03) ---
    transportTitle: "Como você vai? (opcional)",
    transportHint: "Só aparece para quem acompanha. Não muda alertas nem prazos.",
    transportModes: {
      CAR: "Carro",
      MOTORCYCLE: "Moto",
      WALK: "A pé",
      BICYCLE: "Bicicleta",
      PUBLIC_TRANSPORT: "Transporte coletivo",
      OTHER: "Outro",
    } as Record<string, string>,
    transportIcons: {
      CAR: "🚗",
      MOTORCYCLE: "🏍️",
      WALK: "🚶",
      BICYCLE: "🚲",
      PUBLIC_TRANSPORT: "🚌",
      OTHER: "🧭",
    } as Record<string, string>,
    transportRow: "Meio de transporte",
    transportSelected: (label: string) => `${label}, selecionado`,
    metrics: {
      speed: "Velocidade",
      distance: "Percorrido",
      elapsed: "Tempo de trajeto",
      lastUpdate: "Última atualização",
      accuracy: "Precisão",
      heading: "Direção",
      unknown: "—",
      stopped: "Parado",
      kmh: (value: number) => `${value} km/h`,
      approx: "aproximado",
      approxDistance: "Distância aproximada: houve trechos sem sinal no caminho.",
      partial: "parcial",
      partialRoute:
        "Trajeto muito longo: o mapa mostra só a parte mais recente do caminho e a distância pode estar incompleta.",
      since: (time: string) => `desde ${time}`,
      deadline: (time: string) => `prazo ${time}`,
      secondsAgo: (seconds: number) =>
        seconds < 60 ? `há ${seconds} s` : `há ${Math.floor(seconds / 60)} min`,
      accuracyValue: (meters: number) => `± ${Math.round(meters)} m`,
      headingNames: {
        N: "Norte",
        NE: "Nordeste",
        L: "Leste",
        SE: "Sudeste",
        S: "Sul",
        SO: "Sudoeste",
        O: "Oeste",
        NO: "Noroeste",
      } as Record<string, string>,
      details: "Mais indicadores",
      speedDisclaimer:
        "Velocidade e distância são estimativas do GPS do aparelho, não medições oficiais.",
      driverNote: "Se estiver dirigindo, não use o celular. Quem acompanha vê estas informações.",
      routeLegend: "Linha: caminho percorrido. Ponto verde: início.",
    },
    expectedAt: "Chegada prevista",
    arrivedAt: "Chegou às",
    cancelledAt: "Cancelado às",
    overdueAt: "Vencido às",
    ownerOverdue: "O prazo esperado passou sem confirmação.",
    ownerOverdueAction: "Confirme quando estiver em segurança.",
    ownerOverdueNote: "Isso não confirma uma emergência.",
    memberOverdue: (name: string) => {
      const who = name.trim();
      return who
        ? `O prazo de chegada de ${who} passou sem confirmação.`
        : "O prazo de chegada passou sem confirmação.";
    },
    memberOverdueNote: "Isso não confirma uma emergência. Tente entrar em contato de forma segura.",
    memberOverdueGuidance:
      "Se houver indícios de risco imediato, considere acionar os serviços oficiais de emergência.",
    arrivedFeedback: "Chegada confirmada com segurança. Seu grupo foi atualizado.",
    cancelledFeedback: "Trajeto cancelado.",
    locationTitle: "Localização do trajeto",
    locationNotShared: "Localização não compartilhada neste trajeto.",
    groupListTitle: (groupName: string) => `Trajetos de ${groupName}`,
    groupListEmpty: "Nenhum trajeto neste grupo.",
    loadError: "Não foi possível carregar os trajetos.",
  },
  safePlaces: {
    title: "Locais Seguros",
    intro: "Lugares que você usa como destino do Trajeto Seguro. Só você vê seus Locais Seguros.",
    privacyNote:
      "O SafeCircle não acompanha sua localização fora de um trajeto: a área só é verificada enquanto você compartilha a localização de um Trajeto Seguro.",
    empty: "Nenhum Local Seguro cadastrado.",
    emptyHint: "Cadastre lugares como Casa ou Trabalho para escolher como destino de um trajeto.",
    add: "ADICIONAR LOCAL SEGURO",
    limitReached: (limit: number) =>
      `Você já tem ${limit} Locais Seguros. Exclua um para cadastrar outro.`,
    radius: (meters: number) => `Raio: ${meters} m`,
    edit: "Editar",
    remove: "Excluir",
    confirmRemove: (name: string) =>
      `Excluir "${name}"? Trajetos já iniciados com este destino não são afetados.`,
    confirmRemoveYes: "Sim, excluir",
    keep: "Manter",
    removed: "Local Seguro excluído.",
    loadError: "Não foi possível carregar seus Locais Seguros.",
    newTitle: "Novo Local Seguro",
    editTitle: "Editar Local Seguro",
    nameLabel: "Nome",
    namePlaceholder: "Ex.: Casa, Trabalho, Escola",
    nameRequired: "Informe um nome para o local.",
    nameTooLong: "Nome muito longo (máximo de 60 caracteres).",
    pointLabel: "Local no mapa",
    pointHint: "Toque no mapa para escolher o ponto ou use sua localização atual.",
    pointSelected: "Ponto escolhido no mapa.",
    pointMissing: "Nenhum ponto escolhido ainda.",
    useCurrentLocation: "USAR LOCALIZAÇÃO ATUAL",
    locating: "Obtendo localização...",
    locationUnavailable:
      "Não foi possível obter sua localização. Toque no mapa para escolher o ponto.",
    mapUnavailable:
      "O mapa não está disponível neste aparelho. Use sua localização atual para definir o ponto.",
    radiusLabel: "Raio da área de chegada",
    radiusOption: (meters: number) => `${meters} m`,
    radiusCustom: "Personalizado",
    radiusCustomLabel: "Raio em metros (entre 50 e 1000)",
    radiusInvalid: "Informe um raio entre 50 e 1000 metros.",
    save: "SALVAR",
    saving: "Salvando...",
    saved: "Local Seguro salvo.",
  },
  liveLocation: {
    title: "Localização ao vivo",
    description: "Compartilhe sua posição enquanto este alerta estiver ativo.",
    enable: "ATIVAR LOCALIZAÇÃO AO VIVO",
    consentTitle: "Compartilhar localização ao vivo",
    consentBody:
      "Sua localização será compartilhada apenas com os membros deste grupo enquanto o alerta estiver ativo.\n\nVocê pode interromper o compartilhamento a qualquer momento.",
    consentConfirm: "Compartilhar",
    consentCancel: "Agora não",
    starting: "Ativando...",
    statusActive: "Ativa",
    statusStopped: "Interrompida",
    statusStale: "Sem atualização recente",
    statusInactive: "Desativada",
    creatorNote: "Seu grupo pode ver sua localização enquanto o compartilhamento estiver ativo.",
    stop: "PARAR LOCALIZAÇÃO AO VIVO",
    confirmStopMessage: "Parar de compartilhar sua localização com o grupo?",
    confirmStop: "Sim, parar",
    keepSharing: "Continuar compartilhando",
    lastUpdate: (seconds: number) =>
      seconds < 5 ? "Última atualização agora" : `Última atualização há ${seconds} s`,
    accuracy: (meters: number) => `Precisão aproximada: ${Math.round(meters)} m`,
    permissionDenied:
      "Não foi possível ativar a localização ao vivo.\n\nVocê pode continuar usando o alerta normalmente.",
    servicesDisabled:
      "A localização do aparelho está desligada. Ative-a nas configurações para compartilhar sua posição.",
    openSettings: "Abrir configurações",
    degraded: "Sem conexão. A última posição será enviada quando a rede voltar.",
    notSharing: "O usuário não está compartilhando localização ao vivo.",
    waitingFirstPoint: "Localização ainda não disponível.",
    // Compartilhamento ligado, primeiro ponto ainda não gravado: nunca um
    // mapa com coordenada inventada.
    acquiringPosition: "Obtendo localização…",
    noFixYet:
      "Ainda sem posição do GPS. Confira se a localização do aparelho está ligada; se não resolver, pare e ative de novo.",
    center: "CENTRALIZAR",
    serviceNotificationTitle: "SafeCircle: compartilhando sua localização",
    serviceNotificationBody:
      "Seu grupo de confiança vê onde você está. Toque para abrir e parar quando quiser.",
    mapUnavailable: "Mapa indisponível nesta plataforma.",
    mapNotConfigured:
      "O mapa não está disponível nesta versão do app. A posição continua sendo compartilhada com o grupo.",
    openInMaps: "ABRIR NO APP DE MAPAS",
    mapLoadFailed: "Não foi possível carregar o mapa.",
    mapRetry: "TENTAR NOVAMENTE",
    sharingScopeNote:
      "A posição continua sendo atualizada com a tela bloqueada ou o app em segundo plano, enquanto o compartilhamento estiver ligado. Uma notificação fixa mostra isso o tempo todo, e fechar o app encerra o compartilhamento.",
  },
  alertStatus: {
    ACTIVE: "ATIVO",
    RESOLVED: "RESOLVIDO",
    CANCELLED: "CANCELADO",
  } as Record<string, string>,
  alerts: {
    listTitle: "Alertas ativos",
    empty: "Nenhum alerta ativo nos seus grupos.",
    refreshHint: "Puxe para atualizar. A lista também é atualizada ao voltar para o aplicativo.",
    activatedAgo: (minutes: number) => {
      if (minutes < 1) return "Ativado agora";
      if (minutes < 60) return minutes === 1 ? "Ativado há 1 min" : `Ativado há ${minutes} min`;
      const hours = Math.floor(minutes / 60);
      return hours === 1 ? "Ativado há 1 h" : `Ativado há ${hours} h`;
    },
    viewAlert: "Ver alerta",
    loadError: "Não foi possível carregar os alertas.",
  },
  alertDetails: {
    titleActive: "🚨 Alerta ativo",
    titleResolved: "Alerta resolvido",
    titleCancelled: "Alerta cancelado",
    activatedTitle: "Alerta ativado",
    activatedMessage: (groupName: string) => `Seu alerta está ativo no grupo ${groupName}.`,
    activatedNote: "Os membros do grupo poderão visualizar este alerta no SafeCircle.",
    group: "Grupo",
    triggeredBy: "Acionado por",
    time: "Horário",
    status: "Status",
    location: "Localização",
    locationAvailable: "Disponível",
    locationUnavailable: "Não disponível",
    locationAccuracy: (meters: number) => `Precisão aproximada: ${Math.round(meters)} m`,
    resolvedAt: "Encerrado às",
    cancelledAt: "Cancelado às",
    imSafe: "ESTOU EM SEGURANÇA",
    cancelAlert: "CANCELAR ALERTA",
    confirmCancelMessage:
      "Este alerta foi um acionamento acidental? Ele será cancelado e deixará de aparecer como ativo para o grupo.",
    confirmCancel: "Sim, cancelar alerta",
    keepAlert: "Manter alerta",
    resolvedMessage: "Que bom que você está em segurança. O alerta foi encerrado.",
    cancelledMessage: "O alerta foi cancelado.",
    loadError: "Não foi possível carregar o alerta.",
  },
  /**
   * Encaminhamento das notificações do SOS (issue #82). Nunca dizer
   * "entregue", "recebido" ou "grupo avisado": o aceite do serviço de push não
   * prova que alguém viu — só a resposta de um membro prova.
   */
  notificationStatus: {
    PENDING: "Alerta criado. Avisando o grupo...",
    NO_ELIGIBLE_RECIPIENTS:
      "Alerta criado, mas ninguém do grupo pode receber notificações agora. Ligue para alguém ou para o serviço de emergência.",
    FORWARDED: "Notificação encaminhada. Isso não confirma que alguém viu.",
    FAILED:
      "Alerta criado, mas não foi possível avisar o grupo. Ligue para alguém ou para o serviço de emergência.",
    UNCONFIRMED:
      "Alerta criado, mas não foi possível confirmar se o grupo foi avisado. Ligue para alguém ou para o serviço de emergência.",
    callEmergency: "Ligar para o 190",
    callEmergencyHint: "Abre o discador com o número da Polícia Militar (190).",
  },
  notificationReadiness: {
    none: "Ninguém deste grupo pode receber notificações agora. Peça para abrirem o app e ativarem as notificações.",
  },
  roles: {
    OWNER: "Proprietário",
    ADMIN: "Administrador",
    MEMBER: "Membro",
  } as Record<string, string>,
  groups: {
    listTitle: "Meus grupos",
    createCta: "+ Criar grupo",
    memberCount: (count: number) => (count === 1 ? "1 membro" : `${count} membros`),
    youAre: (role: string) => `Você é ${(strings.roles[role] ?? role).toLowerCase()}`,
    empty:
      "Você ainda não participa de nenhum grupo de confiança.\n\nCrie um grupo ou aceite um convite para começar.",
    back: "Voltar",
    loadError: "Não foi possível carregar os grupos.",
  },
  createGroup: {
    title: "Criar grupo de confiança",
    nameLabel: "Nome do grupo",
    submit: "Criar grupo",
    submitting: "Criando...",
  },
  groupDetails: {
    membersTitle: (count: number) => (count === 1 ? "1 membro" : `${count} membros`),
    invite: "Convidar pessoa",
    viewInvitations: "Convites pendentes",
    rename: "Renomear grupo",
    leave: "Sair do grupo",
    remove: "Remover",
    promote: "Tornar administrador",
    demote: "Tornar membro",
    confirmLeaveTitle: "Sair do grupo",
    confirmLeaveMessage: "Tem certeza de que deseja sair deste grupo?",
    confirmRemoveTitle: "Remover membro",
    confirmRemoveMessage: (name: string) => `Remover ${name} do grupo?`,
    // Phase 12
    transferOwnership: "Transferir propriedade",
    confirmTransferMessage: (name: string) =>
      `Tornar ${name} proprietário do grupo? Você passa a ser administrador.`,
    cancel: "Cancelar",
    confirm: "Confirmar",
    // Missão 05.03 — gestão do grupo
    manageTitle: "Gerenciar grupo",
    groupPhotoLabel: (name: string) => `Foto do grupo ${name}`,
    genericGroupIcon: (name: string) => `Grupo ${name}, sem foto`,
    addPhoto: "Adicionar foto do grupo",
    changePhoto: "Alterar foto do grupo",
    removePhoto: "Remover foto do grupo",
    confirmRemovePhoto: "Remover a foto do grupo? Todos os membros voltam a ver o ícone padrão.",
    photoFromGallery: "Escolher da galeria",
    photoFromCamera: "Tirar foto",
    photoPreviewHint: "Assim a foto vai aparecer para os membros do grupo.",
    photoSave: "Salvar foto",
    photoUploading: (percent: number) => `Enviando… ${percent}%`,
    photoSaved: "Foto do grupo atualizada.",
    photoRemoved: "Foto do grupo removida.",
    photoPrivacy:
      "Só os membros do grupo veem esta foto. Ela é recortada e reduzida, e dados como localização e data são removidos antes de salvar.",
    photoStale: "A foto foi alterada por outra pessoa. Mostrando a versão atual.",
    deleteGroup: "Excluir grupo",
    groupGone: "Este grupo não existe mais ou você não participa mais dele.",
  },
  deleteGroup: {
    title: "Excluir grupo",
    intro: (name: string) => `Você está prestes a excluir o grupo "${name}".`,
    permanent: "Esta ação é permanente e não pode ser desfeita.",
    consequencesTitle: "O que acontece:",
    consequences: (members: number, invitations: number) => [
      members <= 1
        ? "Você é o único membro: o grupo deixa de existir."
        : `As ${members} pessoas do grupo, incluindo você, perdem o acesso a ele imediatamente.`,
      "O histórico de alertas, check-ins e trajetos deste grupo é apagado.",
      "Trajetos que também foram compartilhados com outros grupos continuam nesses grupos.",
      invitations > 0
        ? `${invitations === 1 ? "1 convite pendente deixa" : `${invitations} convites pendentes deixam`} de valer.`
        : "Convites pendentes deixam de valer.",
      "A foto do grupo é apagada.",
      "Se este era seu grupo do SOS discreto, escolha outro em Perfil → Preferências de segurança.",
      "Seus outros grupos não mudam.",
    ],
    blockedTitle: "Não é possível excluir agora",
    blocked: (alerts: number, checkins: number, journeys: number) =>
      [
        alerts > 0
          ? `${alerts === 1 ? "1 alerta de SOS ativo" : `${alerts} alertas de SOS ativos`}`
          : null,
        checkins > 0
          ? `${checkins === 1 ? "1 check-in em andamento" : `${checkins} check-ins em andamento`}`
          : null,
        journeys > 0
          ? `${journeys === 1 ? "1 trajeto em andamento" : `${journeys} trajetos em andamento`}`
          : null,
      ]
        .filter(Boolean)
        .join(", ") + ". Aguarde o encerramento e tente de novo.",
    recheck: "Verificar de novo",
    rechecking: "Verificando…",
    typeNameLabel: "Para confirmar, digite o nome do grupo",
    submit: "Excluir grupo definitivamente",
    deleting: "Excluindo…",
    deleted: "Grupo excluído.",
    onlyOwner: "Só quem é proprietário do grupo pode excluí-lo.",
  },
  invite: {
    title: (groupName: string) => `Convidar para ${groupName}`,
    emailLabel: "E-mail",
    submit: "Enviar convite",
    submitting: "Enviando...",
    success:
      "Convite enviado. A pessoa será avisada por e-mail e, se já usar o SafeCircle, por notificação.",
    note: "A pessoa precisa criar a conta com este mesmo e-mail para aceitar o convite.",
  },
  invitations: {
    title: "Convites",
    invitedBy: (name: string) => `Convidado por ${name}`,
    accept: "Aceitar",
    reject: "Recusar",
    empty: "Você não tem convites pendentes.",
  },
  // Phase 12 — exclusão de conta (sem dark patterns: consequências antes da senha)
  accountDeletion: {
    entry: "Excluir minha conta",
    title: "Excluir minha conta",
    permanent: "Esta ação é permanente.",
    consequences:
      "Seus dados pessoais serão removidos conforme a política de retenção aplicável. Alguns registros de auditoria podem permanecer anonimizados pelo período definido.",
    loading: "Verificando sua conta...",
    blockersTitle: "Antes de excluir, resolva:",
    blockerOwnership: (name: string, others: number) =>
      others === 1
        ? `Você é proprietário do grupo "${name}", que tem 1 outro membro. Transfira a propriedade ou remova o membro.`
        : `Você é proprietário do grupo "${name}", que tem ${others} outros membros. Transfira a propriedade ou remova os membros.`,
    blockerAlerts: (count: number) =>
      count === 1
        ? "Você tem 1 alerta ativo. Encerre-o antes."
        : `Você tem ${count} alertas ativos. Encerre-os antes.`,
    blockerCheckins: (count: number) =>
      count === 1
        ? "Você tem 1 check-in em andamento. Confirme ou cancele antes."
        : `Você tem ${count} check-ins em andamento. Confirme ou cancele antes.`,
    blockerJourneys: (count: number) =>
      count === 1
        ? "Você tem 1 trajeto em andamento. Confirme a chegada ou cancele antes."
        : `Você tem ${count} trajetos em andamento. Confirme a chegada ou cancele antes.`,
    impactTitle: "O que será removido:",
    impactGroups: (count: number) =>
      count === 1
        ? "1 grupo em que você é a única pessoa"
        : `${count} grupos em que você é a única pessoa`,
    impactMemberships: (count: number) =>
      count === 1 ? "sua participação em 1 grupo" : `sua participação em ${count} grupos`,
    impactAlerts: (count: number) => (count === 1 ? "1 alerta seu" : `${count} alertas seus`),
    impactCheckins: (count: number) => (count === 1 ? "1 check-in seu" : `${count} check-ins seus`),
    impactJourneys: (count: number) => (count === 1 ? "1 trajeto seu" : `${count} trajetos seus`),
    impactSafePlaces: (count: number) =>
      count === 1 ? "1 Local Seguro seu" : `${count} Locais Seguros seus`,
    impactDevices: (count: number) =>
      count === 1 ? "1 dispositivo de notificação" : `${count} dispositivos de notificação`,
    impactSessions: (count: number) => (count === 1 ? "1 sessão ativa" : `${count} sessões ativas`),
    passwordPrompt: "Digite sua senha para continuar.",
    passwordLabel: "Senha atual",
    continue: "CONTINUAR",
    finalTitle: "Confirmar exclusão",
    finalMessage: "Depois disto não há como recuperar a conta. Excluir mesmo assim?",
    confirm: "EXCLUIR CONTA",
    cancel: "CANCELAR",
    deleting: "Excluindo...",
    blockedNow: "Algo mudou desde a verificação. Revise os itens acima e tente de novo.",
  },
  // Foto de perfil e avatares v1 (ADR 0022)
  profilePhoto: {
    profileTitle: "Meu perfil",
    onboardingTitle: "Personalize seu perfil",
    onboardingBody:
      "Uma foto ajuda as pessoas dos seus grupos a reconhecer você, inclusive no mapa durante um alerta ou trajeto. É opcional.",
    addLater: "Adicionar depois",
    edit: "Editar foto de perfil",
    pickGallery: "Escolher da galeria",
    takePhoto: "Tirar foto",
    remove: "Remover foto",
    confirmRemove:
      "Remover sua foto de perfil? As pessoas dos seus grupos passam a ver suas iniciais.",
    confirmRemoveYes: "Remover",
    confirm: "Usar esta foto",
    chooseAnother: "Escolher outra",
    cancel: "Cancelar",
    retry: "Tentar novamente",
    preparing: "Preparando a foto...",
    uploading: (percent: number) => `Enviando... ${percent}%`,
    removing: "Removendo...",
    saved: "Foto de perfil atualizada.",
    removed: "Foto de perfil removida.",
    previewHint: "É assim que seus grupos vão ver você.",
    visibility:
      "Sua foto fica visível só para quem está hoje nos seus grupos de confiança. Quem já viu pode ter guardado uma cópia: remover a foto não apaga cópias feitas por outras pessoas.",
    unavailable:
      "A foto de perfil ainda não está disponível. Você pode continuar usando o app normalmente.",
    unavailableWithPhoto:
      "O envio de fotos está temporariamente indisponível. Você ainda pode remover a foto atual.",
    cameraDenied: "Sem permissão para usar a câmera. Você ainda pode escolher uma foto da galeria.",
    cameraBlocked:
      "A câmera está bloqueada para o SafeCircle. Libere nas configurações do aparelho ou escolha uma foto da galeria.",
    openSettings: "Abrir configurações",
    pickFailed: "Não foi possível abrir a foto. Tente outra.",
    uploadFailed: "Não foi possível enviar a foto.",
    offline: "Sem conexão. Verifique a internet e tente novamente.",
    avatarLabel: (name: string) => `Foto de ${name}`,
    initialsLabel: (name: string) => `Iniciais de ${name}`,
  },
  validation: {
    nameRequired: "Informe seu nome.",
    emailRequired: "Informe seu e-mail.",
    emailInvalid: "E-mail inválido.",
    passwordRequired: "Informe sua senha.",
    passwordMin: "A senha deve ter ao menos 12 caracteres. Uma frase longa funciona bem.",
    passwordMax: "A senha deve ter no máximo 128 caracteres.",
    confirmPasswordMismatch: "As senhas não coincidem.",
  },
  // Tradução dos códigos de erro estáveis da API para mensagens naturais.
  errors: {
    VALIDATION_ERROR: "Dados inválidos. Verifique os campos.",
    INVALID_CREDENTIALS: "E-mail ou senha inválidos.",
    UNAUTHORIZED: "Sua sessão expirou. Entre novamente.",
    EMAIL_ALREADY_IN_USE: "Este e-mail já está em uso.",
    INVALID_REFRESH_TOKEN: "Sessão inválida. Entre novamente.",
    SESSION_EXPIRED: "Sua sessão expirou. Entre novamente.",
    SESSION_REVOKED: "Sua sessão foi encerrada. Entre novamente.",
    RATE_LIMITED: "Muitas tentativas. Aguarde um instante e tente novamente.",
    INTERNAL_ERROR: "Erro interno. Tente novamente mais tarde.",
    // Phase 11 — hardening HTTP e sessões
    PAYLOAD_TOO_LARGE: "Os dados enviados são grandes demais.",
    UNSUPPORTED_MEDIA_TYPE: "Formato de dados não suportado.",
    ORIGIN_NOT_ALLOWED: "Esta origem não tem permissão para acessar o serviço.",
    SESSION_NOT_FOUND: "Sessão não encontrada.",
    // Phase 12 — exclusão de conta e propriedade de grupo
    ACCOUNT_DELETION_BLOCKED_BY_GROUP_OWNERSHIP:
      "Transfira a propriedade dos seus grupos com outros membros antes de excluir a conta.",
    ACCOUNT_DELETION_BLOCKED_BY_ACTIVE_RESOURCES:
      "Encerre seus alertas, check-ins e trajetos em andamento antes de excluir a conta.",
    OWNERSHIP_TRANSFER_TARGET_INVALID:
      "A propriedade só pode ser transferida para outro membro do grupo.",
    NETWORK: "Não foi possível conectar ao servidor.",
    // Phase 2 — Grupos de Confiança
    GROUP_NOT_FOUND: "Grupo não encontrado.",
    GROUP_NAME_INVALID: "Nome de grupo inválido.",
    INSUFFICIENT_GROUP_ROLE: "Você não tem permissão para esta ação no grupo.",
    ALREADY_GROUP_MEMBER: "Esta pessoa já é membro do grupo.",
    CANNOT_INVITE_SELF: "Você não pode convidar a si mesmo.",
    INVITATION_ALREADY_PENDING: "Já existe um convite pendente para este e-mail.",
    INVITATION_NOT_FOUND: "Convite não encontrado.",
    INVITATION_EXPIRED: "Este convite expirou.",
    INVITATION_ALREADY_PROCESSED: "Este convite já foi processado.",
    INVITATION_NOT_FOR_USER: "Este convite não é para você.",
    OWNER_CANNOT_LEAVE_GROUP: "O proprietário não pode sair do grupo.",
    CANNOT_REMOVE_OWNER: "Não é possível remover o proprietário.",
    INVALID_GROUP_ROLE: "Papel de grupo inválido.",
    MEMBER_NOT_FOUND: "Membro não encontrado.",
    // Phase 3 — Alerta de Emergência
    FORBIDDEN: "Você não tem permissão para esta ação.",
    ALERT_NOT_FOUND: "Alerta não encontrado.",
    ALERT_ALREADY_ACTIVE: "Você já possui um alerta ativo neste grupo.",
    INVALID_ALERT_TRANSITION: "Este alerta já foi encerrado.",
    INVALID_IDEMPOTENCY_KEY: "Não foi possível registrar o alerta. Tente novamente.",
    IDEMPOTENCY_KEY_REUSED: "Não foi possível registrar o alerta. Tente novamente.",
    // Phase 4 — Notificações Push
    INVALID_PUSH_TOKEN: "Não foi possível ativar as notificações neste aparelho.",
    INVALID_DEVICE_ID: "Não foi possível ativar as notificações neste aparelho.",
    INVALID_PUSH_PLATFORM: "Notificações push não estão disponíveis nesta plataforma.",
    PUSH_DEVICE_NOT_FOUND: "Dispositivo de notificações não encontrado.",
    // Phase 5 — Tempo Real / respostas do grupo
    ALERT_NOT_ACTIVE: "Este alerta não está mais ativo.",
    // Phase 6 — Localização ao Vivo
    LIVE_LOCATION_NOT_ACTIVE: "O compartilhamento de localização ao vivo não está ativo.",
    LOCATION_UPDATE_TOO_FREQUENT: "Atualizações de localização muito frequentes.",
    DEVICE_STATUS_UNAVAILABLE: "O status de bateria e conexão não está disponível.",
    DEVICE_STATUS_OTHER_SOURCE: "Outro celular seu já compartilha a bateria nesta atividade.",
    DEVICE_STATUS_NOT_ACTIVE: "O compartilhamento de bateria não está ativo neste celular.",
    DEVICE_STATUS_TOO_FREQUENT: "Atualizações de bateria muito frequentes.",
    // Phase 7 — Check-in de Segurança
    CHECKIN_NOT_FOUND: "Check-in não encontrado.",
    CHECKIN_ALREADY_ACTIVE: "Você já possui um check-in ativo neste grupo.",
    INVALID_CHECKIN_TRANSITION: "Este check-in já foi encerrado.",
    INVALID_CHECKIN_DUE_AT: "Prazo inválido. Escolha entre 5 minutos e 24 horas.",
    // Phase 8 — Trajeto Seguro
    JOURNEY_NOT_FOUND: "Trajeto não encontrado.",
    JOURNEY_ALREADY_ACTIVE: "Você já possui um trajeto em andamento.",
    JOURNEY_NOT_ACTIVE: "Este trajeto não está mais ativo.",
    INVALID_JOURNEY_EXPECTED_ARRIVAL:
      "Horário de chegada inválido. Escolha entre 10 minutos e 24 horas.",
    INVALID_JOURNEY_TRANSITION: "Este trajeto já foi encerrado.",
    JOURNEY_LIVE_LOCATION_NOT_ACTIVE:
      "O compartilhamento de localização do trajeto não está ativo.",
    JOURNEY_LIVE_LOCATION_DISABLED: "Este trajeto não habilitou o compartilhamento de localização.",
    // Trajeto multigrupos (ADR 0021)
    MULTI_GROUP_JOURNEY_UNAVAILABLE:
      "Compartilhar com mais de um grupo ainda não está disponível. Escolha um grupo.",
    JOURNEY_LAST_GROUP:
      "Este é o último grupo do trajeto. Para parar de compartilhar, cancele o trajeto.",
    // Locais Seguros v1
    SAFE_PLACE_NOT_FOUND: "Local Seguro não encontrado.",
    SAFE_PLACE_LIMIT_REACHED: "Você já tem 20 Locais Seguros. Exclua um para cadastrar outro.",
    // Foto de perfil (ADR 0022)
    PROFILE_PHOTOS_UNAVAILABLE: "A foto de perfil ainda não está disponível.",
    PROFILE_PHOTO_NOT_FOUND: "Foto de perfil não encontrada.",
    PROFILE_PHOTO_UNSUPPORTED: "Formato de imagem não aceito. Escolha uma foto JPEG, PNG ou WebP.",
    PROFILE_PHOTO_INVALID: "Não foi possível usar esta imagem. Escolha outra foto.",
    PROFILE_PHOTO_PRECONDITION_REQUIRED: "Atualize a tela e tente de novo.",
    PROFILE_PHOTO_CONFLICT: "Sua foto mudou em outro aparelho. Atualize e tente de novo.",
    // Missão 05.03 — exclusão e foto do grupo
    GROUP_DELETE_CONFIRMATION_MISMATCH:
      "O nome digitado não confere com o nome do grupo. Confira e tente de novo.",
    CONCURRENT_UPDATE_CONFLICT: "Outra alteração aconteceu ao mesmo tempo. Tente de novo.",
    GROUP_DELETION_BLOCKED_BY_ACTIVE_RESOURCES:
      "Há um alerta, check-in ou trajeto em andamento neste grupo. Aguarde o encerramento para excluir.",
    GROUP_PHOTO_NOT_FOUND: "Foto do grupo não encontrada.",
    PROFILE_PHOTO_BUSY: "Muitas fotos sendo enviadas agora. Tente novamente em instantes.",
  } as Record<string, string>,
} as const;

export type Strings = typeof ptBR;

/** Idioma padrão do produto. */
export const strings = ptBR;

/** Converte um código de erro da API em mensagem pt-BR. */
export function translateErrorCode(code: string | undefined): string {
  if (code && code in ptBR.errors) {
    return ptBR.errors[code] as string;
  }
  return ptBR.common.genericError;
}

/**
 * Mensagem pt-BR para qualquer erro (Phase 9).
 *
 * Erros esperados (validação, autorização, conflito) mostram só a mensagem —
 * acrescentar um código a eles seria ruído. Falhas **inesperadas** (5xx)
 * ganham o código de suporte, que é exatamente o `errorId`/`requestId` do log
 * do servidor: é o que torna um "erro interno" investigável.
 *
 * `fallback` cobre o que não veio da API (ex.: falha ao carregar uma lista).
 */
export function translateApiError(error: unknown, fallback: string = ptBR.common.genericError) {
  if (!(error instanceof ApiError)) {
    return fallback;
  }
  const message = translateErrorCode(error.code);
  const unexpected = error.status >= 500 || error.code === "INTERNAL_ERROR";
  return unexpected && error.supportCode
    ? `${message}\n\n${ptBR.errorBoundary.supportCode(error.supportCode)}`
    : message;
}
