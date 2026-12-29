/**
 * Erros de aplicação com códigos estáveis e legíveis por máquina (README §16).
 *
 * A API responde com o `code`; o app mobile traduz para mensagens em pt-BR.
 * Nunca retornar stack trace ou mensagens cruas do PostgreSQL ao cliente.
 */
export type ErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_CREDENTIALS"
  | "UNAUTHORIZED"
  | "EMAIL_ALREADY_IN_USE"
  | "INVALID_REFRESH_TOKEN"
  | "SESSION_EXPIRED"
  | "SESSION_REVOKED"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR"
  // Rota inexistente (Phase 9): mesmo formato dos demais erros.
  | "NOT_FOUND"
  // Phase 11 — hardening HTTP e sessões
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "ORIGIN_NOT_ALLOWED"
  | "SESSION_NOT_FOUND"
  // Phase 12 — exclusão de conta e transferência de propriedade
  | "ACCOUNT_DELETION_BLOCKED_BY_GROUP_OWNERSHIP"
  | "ACCOUNT_DELETION_BLOCKED_BY_ACTIVE_RESOURCES"
  | "OWNERSHIP_TRANSFER_TARGET_INVALID"
  // Phase 2 — Grupos de Confiança
  | "GROUP_NOT_FOUND"
  | "GROUP_NAME_INVALID"
  | "GROUP_DELETE_CONFIRMATION_MISMATCH"
  | "GROUP_DELETION_BLOCKED_BY_ACTIVE_RESOURCES"
  | "CONCURRENT_UPDATE_CONFLICT"
  | "GROUP_PHOTO_NOT_FOUND"
  | "INSUFFICIENT_GROUP_ROLE"
  | "ALREADY_GROUP_MEMBER"
  | "CANNOT_INVITE_SELF"
  | "INVITATION_ALREADY_PENDING"
  | "INVITATION_NOT_FOUND"
  | "INVITATION_EXPIRED"
  | "INVITATION_ALREADY_PROCESSED"
  | "INVITATION_NOT_FOR_USER"
  | "OWNER_CANNOT_LEAVE_GROUP"
  | "CANNOT_REMOVE_OWNER"
  | "INVALID_GROUP_ROLE"
  | "MEMBER_NOT_FOUND"
  // Genérico: autenticado, mas sem permissão para a ação (README §16).
  | "FORBIDDEN"
  // Phase 3 — Alerta de Emergência
  | "ALERT_NOT_FOUND"
  | "ALERT_ALREADY_ACTIVE"
  | "INVALID_ALERT_TRANSITION"
  | "INVALID_IDEMPOTENCY_KEY"
  | "IDEMPOTENCY_KEY_REUSED"
  // Phase 4 — Notificações Push
  | "INVALID_PUSH_TOKEN"
  | "INVALID_DEVICE_ID"
  | "INVALID_PUSH_PLATFORM"
  | "PUSH_DEVICE_NOT_FOUND"
  // Phase 5 — Tempo Real / acknowledgements
  | "ALERT_NOT_ACTIVE"
  // Phase 6 — Localização ao Vivo
  | "LIVE_LOCATION_NOT_ACTIVE"
  | "LOCATION_UPDATE_TOO_FREQUENT"
  // Status de bateria e conectividade (ADR 0020)
  | "DEVICE_STATUS_UNAVAILABLE"
  | "DEVICE_STATUS_OTHER_SOURCE"
  | "DEVICE_STATUS_NOT_ACTIVE"
  | "DEVICE_STATUS_TOO_FREQUENT"
  | "DEVICE_STATUS_ACCOUNT_MISMATCH"
  | "DEVICE_STATUS_NOT_RESTORABLE"
  // Phase 7 — Check-in de Segurança
  | "CHECKIN_NOT_FOUND"
  | "CHECKIN_ALREADY_ACTIVE"
  | "INVALID_CHECKIN_TRANSITION"
  | "INVALID_CHECKIN_DUE_AT"
  // Phase 8 — Trajeto Seguro
  | "JOURNEY_NOT_FOUND"
  | "JOURNEY_ALREADY_ACTIVE"
  | "JOURNEY_NOT_ACTIVE"
  | "INVALID_JOURNEY_EXPECTED_ARRIVAL"
  | "INVALID_JOURNEY_TRANSITION"
  | "JOURNEY_LIVE_LOCATION_NOT_ACTIVE"
  | "JOURNEY_LIVE_LOCATION_DISABLED"
  // Trajeto multigrupos (ADR 0021)
  | "MULTI_GROUP_JOURNEY_UNAVAILABLE"
  | "JOURNEY_LAST_GROUP"
  // Locais Seguros v1 (ADR 0017)
  | "SAFE_PLACE_NOT_FOUND"
  | "SAFE_PLACE_LIMIT_REACHED"
  // Foto de perfil v1 (ADR 0022)
  | "PROFILE_PHOTOS_UNAVAILABLE"
  | "PROFILE_PHOTO_NOT_FOUND"
  | "PROFILE_PHOTO_UNSUPPORTED"
  | "PROFILE_PHOTO_INVALID"
  | "PROFILE_PHOTO_PRECONDITION_REQUIRED"
  | "PROFILE_PHOTO_CONFLICT"
  | "PROFILE_PHOTO_BUSY";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export const errors = {
  validation: (details?: unknown) =>
    new AppError("VALIDATION_ERROR", 400, "Dados inválidos.", details),
  invalidCredentials: () => new AppError("INVALID_CREDENTIALS", 401, "E-mail ou senha inválidos."),
  unauthorized: () => new AppError("UNAUTHORIZED", 401, "Não autenticado."),
  emailAlreadyInUse: () => new AppError("EMAIL_ALREADY_IN_USE", 409, "E-mail já está em uso."),
  invalidRefreshToken: () => new AppError("INVALID_REFRESH_TOKEN", 401, "Refresh token inválido."),
  sessionExpired: () => new AppError("SESSION_EXPIRED", 401, "Sessão expirada."),
  sessionRevoked: () => new AppError("SESSION_REVOKED", 401, "Sessão revogada."),

  // Phase 11 — hardening HTTP e sessões
  rateLimited: () =>
    new AppError("RATE_LIMITED", 429, "Muitas requisições. Tente novamente em instantes."),
  payloadTooLarge: () =>
    new AppError("PAYLOAD_TOO_LARGE", 413, "Corpo da requisição excede o limite permitido."),
  unsupportedMediaType: () =>
    new AppError("UNSUPPORTED_MEDIA_TYPE", 415, "Tipo de conteúdo não suportado."),
  originNotAllowed: () => new AppError("ORIGIN_NOT_ALLOWED", 403, "Origem não permitida."),
  sessionNotFound: () => new AppError("SESSION_NOT_FOUND", 404, "Sessão não encontrada."),

  // Phase 12 — exclusão de conta e transferência de propriedade
  accountDeletionBlockedByGroupOwnership: (details: unknown) =>
    new AppError(
      "ACCOUNT_DELETION_BLOCKED_BY_GROUP_OWNERSHIP",
      409,
      "Transfira a propriedade dos seus grupos com outros membros antes de excluir a conta.",
      details,
    ),
  accountDeletionBlockedByActiveResources: (details: unknown) =>
    new AppError(
      "ACCOUNT_DELETION_BLOCKED_BY_ACTIVE_RESOURCES",
      409,
      "Encerre seus alertas, check-ins e trajetos em andamento antes de excluir a conta.",
      details,
    ),
  ownershipTransferTargetInvalid: () =>
    new AppError(
      "OWNERSHIP_TRANSFER_TARGET_INVALID",
      400,
      "A propriedade só pode ser transferida para outro membro do grupo.",
    ),

  // Phase 2 — Grupos de Confiança
  groupNotFound: () => new AppError("GROUP_NOT_FOUND", 404, "Grupo não encontrado."),
  groupNameInvalid: () => new AppError("GROUP_NAME_INVALID", 400, "Nome de grupo inválido."),
  // Missão 05.03 — exclusão e foto do grupo
  groupDeleteConfirmationMismatch: () =>
    new AppError(
      "GROUP_DELETE_CONFIRMATION_MISMATCH",
      400,
      "Digite o nome do grupo exatamente como aparece para confirmar a exclusão.",
    ),
  /** Duas operações colidiram no banco (deadlock/serialização): pode tentar de novo. */
  concurrentUpdateConflict: () =>
    new AppError(
      "CONCURRENT_UPDATE_CONFLICT",
      409,
      "Outra alteração aconteceu ao mesmo tempo. Tente de novo.",
    ),
  groupDeletionBlockedByActiveResources: (details: unknown) =>
    new AppError(
      "GROUP_DELETION_BLOCKED_BY_ACTIVE_RESOURCES",
      409,
      "Há um alerta, check-in ou trajeto em andamento neste grupo. Aguarde o encerramento para excluir.",
      details,
    ),
  groupPhotoNotFound: () =>
    new AppError("GROUP_PHOTO_NOT_FOUND", 404, "Foto do grupo não encontrada."),
  insufficientGroupRole: () =>
    new AppError("INSUFFICIENT_GROUP_ROLE", 403, "Permissão insuficiente no grupo."),
  alreadyGroupMember: () =>
    new AppError("ALREADY_GROUP_MEMBER", 409, "Esta pessoa já é membro do grupo."),
  cannotInviteSelf: () =>
    new AppError("CANNOT_INVITE_SELF", 400, "Você não pode convidar a si mesmo."),
  invitationAlreadyPending: () =>
    new AppError("INVITATION_ALREADY_PENDING", 409, "Já existe um convite pendente."),
  invitationNotFound: () => new AppError("INVITATION_NOT_FOUND", 404, "Convite não encontrado."),
  invitationExpired: () => new AppError("INVITATION_EXPIRED", 410, "Convite expirado."),
  invitationAlreadyProcessed: () =>
    new AppError("INVITATION_ALREADY_PROCESSED", 409, "Convite já processado."),
  invitationNotForUser: () =>
    new AppError("INVITATION_NOT_FOR_USER", 403, "Este convite não é para você."),
  ownerCannotLeaveGroup: () =>
    new AppError("OWNER_CANNOT_LEAVE_GROUP", 403, "O proprietário não pode sair do grupo."),
  cannotRemoveOwner: () =>
    new AppError("CANNOT_REMOVE_OWNER", 403, "Não é possível remover o proprietário."),
  invalidGroupRole: () => new AppError("INVALID_GROUP_ROLE", 400, "Papel de grupo inválido."),
  memberNotFound: () => new AppError("MEMBER_NOT_FOUND", 404, "Membro não encontrado."),

  forbidden: () => new AppError("FORBIDDEN", 403, "Você não tem permissão para esta ação."),

  // Phase 3 — Alerta de Emergência
  alertNotFound: () => new AppError("ALERT_NOT_FOUND", 404, "Alerta não encontrado."),
  alertAlreadyActive: () =>
    new AppError("ALERT_ALREADY_ACTIVE", 409, "Você já possui um alerta ativo neste grupo."),
  invalidAlertTransition: () =>
    new AppError("INVALID_ALERT_TRANSITION", 409, "Transição de estado do alerta inválida."),
  invalidIdempotencyKey: () =>
    new AppError("INVALID_IDEMPOTENCY_KEY", 400, "Cabeçalho Idempotency-Key ausente ou inválido."),
  idempotencyKeyReused: () =>
    new AppError(
      "IDEMPOTENCY_KEY_REUSED",
      409,
      "Idempotency-Key já utilizada com uma requisição diferente.",
    ),

  // Phase 4 — Notificações Push
  invalidPushToken: () => new AppError("INVALID_PUSH_TOKEN", 400, "Push token inválido."),
  invalidDeviceId: () =>
    new AppError("INVALID_DEVICE_ID", 400, "Identificador de dispositivo inválido."),
  invalidPushPlatform: () =>
    new AppError("INVALID_PUSH_PLATFORM", 400, "Plataforma de push inválida."),
  pushDeviceNotFound: () =>
    new AppError("PUSH_DEVICE_NOT_FOUND", 404, "Dispositivo de push não encontrado."),

  // Phase 5 — Tempo Real / acknowledgements
  alertNotActive: () => new AppError("ALERT_NOT_ACTIVE", 409, "Este alerta não está mais ativo."),

  // Phase 6 — Localização ao Vivo
  liveLocationNotActive: () =>
    new AppError(
      "LIVE_LOCATION_NOT_ACTIVE",
      409,
      "O compartilhamento de localização ao vivo não está ativo.",
    ),
  locationUpdateTooFrequent: () =>
    new AppError(
      "LOCATION_UPDATE_TOO_FREQUENT",
      429,
      "Atualizações de localização muito frequentes.",
    ),

  // Status de bateria e conectividade (ADR 0020)
  /** Recurso desligado no servidor: mesma resposta de rota inexistente para o app. */
  deviceStatusUnavailable: () =>
    new AppError(
      "DEVICE_STATUS_UNAVAILABLE",
      404,
      "O status de bateria e conexão não está disponível.",
    ),
  deviceStatusOtherSource: () =>
    new AppError(
      "DEVICE_STATUS_OTHER_SOURCE",
      409,
      "Outro aparelho já compartilha a bateria nesta atividade.",
    ),
  deviceStatusNotActive: () =>
    new AppError(
      "DEVICE_STATUS_NOT_ACTIVE",
      409,
      "O compartilhamento de bateria e conexão não está ativo neste aparelho.",
    ),
  /** Revogação registrada por outra conta (token trocado no aparelho). */
  deviceStatusAccountMismatch: () =>
    new AppError(
      "DEVICE_STATUS_ACCOUNT_MISMATCH",
      409,
      "A revogação pertence a outra conta deste aparelho.",
    ),
  /** Restauração pedida, mas o compartilhamento não está mais ativo nesta sessão. */
  deviceStatusNotRestorable: () =>
    new AppError(
      "DEVICE_STATUS_NOT_RESTORABLE",
      409,
      "Este compartilhamento de bateria e conexão não está mais ativo.",
    ),
  deviceStatusTooFrequent: () =>
    new AppError(
      "DEVICE_STATUS_TOO_FREQUENT",
      429,
      "Atualizações de bateria e conexão muito frequentes.",
    ),

  // Phase 7 — Check-in de Segurança
  checkinNotFound: () => new AppError("CHECKIN_NOT_FOUND", 404, "Check-in não encontrado."),
  checkinAlreadyActive: () =>
    new AppError("CHECKIN_ALREADY_ACTIVE", 409, "Você já possui um check-in ativo neste grupo."),
  invalidCheckinTransition: () =>
    new AppError("INVALID_CHECKIN_TRANSITION", 409, "Transição de estado do check-in inválida."),
  invalidCheckinDueAt: (message = "Prazo do check-in inválido.") =>
    new AppError("INVALID_CHECKIN_DUE_AT", 400, message),

  // Phase 8 — Trajeto Seguro
  journeyNotFound: () => new AppError("JOURNEY_NOT_FOUND", 404, "Trajeto não encontrado."),
  journeyAlreadyActive: () =>
    new AppError("JOURNEY_ALREADY_ACTIVE", 409, "Você já possui um trajeto em andamento."),
  journeyNotActive: () => new AppError("JOURNEY_NOT_ACTIVE", 409, "Este trajeto não está ativo."),
  invalidJourneyExpectedArrival: (message = "Horário de chegada previsto inválido.") =>
    new AppError("INVALID_JOURNEY_EXPECTED_ARRIVAL", 400, message),
  invalidJourneyTransition: () =>
    new AppError("INVALID_JOURNEY_TRANSITION", 409, "Transição de estado do trajeto inválida."),
  journeyLiveLocationNotActive: () =>
    new AppError(
      "JOURNEY_LIVE_LOCATION_NOT_ACTIVE",
      409,
      "O compartilhamento de localização do trajeto não está ativo.",
    ),
  // Locais Seguros v1 (ADR 0017)
  safePlaceNotFound: () =>
    new AppError("SAFE_PLACE_NOT_FOUND", 404, "Local Seguro não encontrado."),
  safePlaceLimitReached: (limit: number) =>
    new AppError(
      "SAFE_PLACE_LIMIT_REACHED",
      409,
      `Você já tem ${limit} Locais Seguros. Exclua um para cadastrar outro.`,
    ),

  // Trajeto multigrupos (ADR 0021)
  multiGroupJourneyUnavailable: () =>
    new AppError(
      "MULTI_GROUP_JOURNEY_UNAVAILABLE",
      409,
      "Compartilhar um trajeto com mais de um grupo ainda não está disponível.",
    ),
  journeyLastGroup: () =>
    new AppError(
      "JOURNEY_LAST_GROUP",
      409,
      "Este é o último grupo do trajeto. Para parar de compartilhar, cancele o trajeto.",
    ),

  // Foto de perfil v1 (ADR 0022). "Não encontrada" cobre igualmente: pessoa
  // inexistente, sem grupo em comum e sem foto (anti-IDOR / anti-enumeração).
  profilePhotosUnavailable: () =>
    new AppError("PROFILE_PHOTOS_UNAVAILABLE", 404, "Fotos de perfil ainda não estão disponíveis."),
  profilePhotoNotFound: () =>
    new AppError("PROFILE_PHOTO_NOT_FOUND", 404, "Foto de perfil não encontrada."),
  profilePhotoUnsupported: () =>
    new AppError(
      "PROFILE_PHOTO_UNSUPPORTED",
      415,
      "Formato de imagem não aceito. Use uma foto JPEG, PNG ou WebP.",
    ),
  profilePhotoInvalid: () =>
    new AppError(
      "PROFILE_PHOTO_INVALID",
      422,
      "Não foi possível processar esta imagem. Escolha outra foto.",
    ),
  profilePhotoPreconditionRequired: () =>
    new AppError(
      "PROFILE_PHOTO_PRECONDITION_REQUIRED",
      428,
      "Informe a versão atual da foto (If-Match) ou If-None-Match: *.",
    ),
  profilePhotoConflict: () =>
    new AppError(
      "PROFILE_PHOTO_CONFLICT",
      412,
      "Sua foto de perfil mudou em outro aparelho. Atualize e tente de novo.",
    ),
  profilePhotoBusy: () =>
    new AppError(
      "PROFILE_PHOTO_BUSY",
      503,
      "Muitas fotos sendo processadas agora. Tente novamente em instantes.",
    ),

  journeyLiveLocationDisabled: () =>
    new AppError(
      "JOURNEY_LIVE_LOCATION_DISABLED",
      409,
      "Este trajeto não habilitou o compartilhamento de localização.",
    ),
};
