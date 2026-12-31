// SPDX-License-Identifier: AGPL-3.0-or-later

import {deserialize, serialize} from 'node:v8';
import {
	type ChannelID,
	channelIdToMessageId,
	createChannelID,
	createUserID,
	type GuildID,
	type MessageID,
	type UserID,
} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {mapChannelToResponse} from '@app/api/channel/ChannelMappers';
import {ThreadPromotionRepository} from '@app/api/channel/repositories/ThreadPromotionRepository';
import type {AuthenticatedChannel, AuthenticatedThread} from '@app/api/channel/services/AuthenticatedChannel';
import {cloneAttachments, cloneOwnedEmbedAttachments} from '@app/api/channel/services/message/MessageHelpers';
import {MessageWriteLock} from '@app/api/channel/services/message/MessageWriteLock';
import {dispatchThreadPromotion} from '@app/api/channel/services/thread/ThreadDispatch';
import {planThreadPromotionPermissions} from '@app/api/channel/services/thread/ThreadPromotionPermissions';
import {getThreadPromotionSource} from '@app/api/channel/services/thread/ThreadPromotionSource';
import type {ThreadServiceContext} from '@app/api/channel/services/thread/ThreadServiceContext';
import {withRetryingLock} from '@app/api/channel/utils/RetryingLock';
import {SYSTEM_USER_ID} from '@app/api/constants/Core';
import type {MessageEmbed, MessagePoll, MessageRow} from '@app/api/database/types/MessageTypes';
import type {ThreadPromotionRow} from '@app/api/database/types/ThreadTypes';
import type {ThreadViewer} from '@app/api/experiment/ChannelThreadsGate';
import type {GuildAuditLogChange} from '@app/api/guild/GuildAuditLogTypes';
import {getNextGlobalChannelPosition} from '@app/api/guild/services/channel/ChannelHelpers';
import {contentModerationService} from '@app/api/infrastructure/ContentModerationService';
import {resolveLimitSafe} from '@app/api/limits/LimitConfigUtils';
import {createLimitMatchContext} from '@app/api/limits/LimitMatchContextBuilder';
import type {RequestCache} from '@app/api/middleware/RequestCacheMiddleware';
import type {Channel} from '@app/api/models/Channel';
import type {ThreadMember} from '@app/api/models/ThreadMember';
import type {User} from '@app/api/models/User';
import {defaultUserGuildSettingsRow} from '@app/api/models/UserGuildSettings';
import {invalidateReadStateChannelMeta} from '@app/api/read_state/ReadStateChannelMeta';
import {getMessageSearchService} from '@app/api/SearchFactory';
import {messageSearchKey} from '@app/api/search/message/MessageSearchSerializer';
import {runSearchWrite} from '@app/api/search/SearchBackgroundWrite';
import {queueThreadSearchDocumentDeletion} from '@app/api/search/thread/ThreadSearchService';
import {assertAccountNotLimited} from '@app/api/user/AccountLimit';
import {dispatchUserGuildSettingsUpdate} from '@app/api/user/UserGuildSettingsThreadView';
import {mapWithConcurrency} from '@app/api/utils/ConcurrencyUtils';
import {inputValidationErrorFromZodIssues} from '@app/api/Validator';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {ChannelTypes, MessageFlags, MessageTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {GuildFeatures} from '@fluxer/constants/src/GuildConstants';
import {MAX_CHANNELS_PER_CATEGORY, MAX_GUILD_CHANNELS} from '@fluxer/constants/src/LimitConstants';
import {MAX_THREAD_MEMBERS, ThreadMemberFlags} from '@fluxer/constants/src/ThreadConstants';
import {canPromoteThread} from '@fluxer/constants/src/ThreadPermissionUtils';
import {UserNotificationSettings} from '@fluxer/constants/src/UserConstants';
import {ValidationErrorCodes} from '@fluxer/constants/src/ValidationErrorCodes';
import {InvalidChannelTypeError} from '@fluxer/errors/src/domains/channel/InvalidChannelTypeError';
import {MaxCategoryChannelsError} from '@fluxer/errors/src/domains/channel/MaxCategoryChannelsError';
import {ThreadPromotionConflictError} from '@fluxer/errors/src/domains/channel/ThreadPromotionConflictError';
import {ThreadPromotionInProgressError} from '@fluxer/errors/src/domains/channel/ThreadPromotionInProgressError';
import {ThreadPromotionNameConflictError} from '@fluxer/errors/src/domains/channel/ThreadPromotionNameConflictError';
import {ThreadPromotionSourceUnavailableError} from '@fluxer/errors/src/domains/channel/ThreadPromotionSourceUnavailableError';
import {UnknownChannelError} from '@fluxer/errors/src/domains/channel/UnknownChannelError';
import {InputValidationError} from '@fluxer/errors/src/domains/core/InputValidationError';
import {MissingPermissionsError} from '@fluxer/errors/src/domains/core/MissingPermissionsError';
import {ThrottledError} from '@fluxer/errors/src/domains/core/ThrottledError';
import {MaxGuildChannelsError} from '@fluxer/errors/src/domains/guild/MaxGuildChannelsError';
import {
	PromotedTextChannelResponse,
	type PromoteThreadRequest,
	type PromoteThreadResponse,
} from '@fluxer/schema/src/domains/channel/ThreadPromotionSchemas';
import {ChannelNameType, GeneralChannelNameType} from '@fluxer/schema/src/primitives/ChannelValidators';
import {makeBucket} from '@fluxer/snowflake/src/SnowflakeBuckets';

const TEXT_LIKE_CHANNEL_TYPES = new Set<number>([
	ChannelTypes.GUILD_TEXT,
	ChannelTypes.GUILD_ANNOUNCEMENT,
	ChannelTypes.GUILD_FORUM,
	ChannelTypes.GUILD_MEDIA,
]);
const PRESERVED_STARTER_FLAGS = MessageFlags.SUPPRESS_EMBEDS | MessageFlags.VOICE_MESSAGE;

interface PromoteParams {
	channelId: ChannelID;
	user: User;
	viewer: ThreadViewer;
	body: PromoteThreadRequest;
	requestCache: RequestCache;
	auditLogReason: string | null;
}

const LOCK_TTL_SECONDS = 30;

function notificationsFromThreadFlags(flags: number): number {
	if (flags & ThreadMemberFlags.NO_MESSAGES) return UserNotificationSettings.NO_MESSAGES;
	if (flags & ThreadMemberFlags.ONLY_MENTIONS) return UserNotificationSettings.ONLY_MENTIONS;
	if (flags & ThreadMemberFlags.ALL_MESSAGES) return UserNotificationSettings.ALL_MESSAGES;
	return UserNotificationSettings.INHERIT;
}

export class ThreadPromotionService {
	private readonly promotions = new ThreadPromotionRepository();

	constructor(private readonly ctx: ThreadServiceContext) {}

	async promote(params: PromoteParams): Promise<PromoteThreadResponse> {
		assertAccountNotLimited(params.user);
		const channel = await this.ctx.channelRepository.channelData.findUnique(params.channelId, {fresh: true});
		if (channel?.guildId == null) throw new UnknownChannelError();
		// Check access before contending for a lock or reporting journal state.
		const existing = await this.promotions.get(channel.id);
		if (channel.isThread() || existing?.phase === 'published' || existing?.actor_id !== params.user.id) {
			await this.authenticate(params, channel.id);
		}
		const guildId = channel.guildId;
		try {
			// The cache lock is per thread (the durable lock is per thread too): promoting two different
			// threads in the same guild must not serialize or 409 each other.
			return await withRetryingLock(
				this.ctx.cacheService,
				`thread-promotion:${channel.id}`,
				() => this.promotions.withTransition(channel.id, () => this.promoteLocked(params, guildId)),
				LOCK_TTL_SECONDS,
			);
		} catch (error) {
			if (error instanceof ThrottledError) throw new ThreadPromotionInProgressError();
			throw error;
		}
	}

	private authenticate(params: PromoteParams, channelId: ChannelID): Promise<AuthenticatedChannel> {
		return this.ctx.channelAuth.getChannelAuthenticated({
			userId: params.user.id,
			channelId,
			viewer: params.viewer,
			fresh: true,
		});
	}

	private async hasGuildPromotionAuthority(guildId: GuildID, userId: UserID): Promise<boolean> {
		const permissions = await this.ctx.gatewayService.getUserPermissions({guildId, userId});
		return (
			(permissions & (Permissions.ADMINISTRATOR | Permissions.MANAGE_GUILD)) !== 0n &&
			(permissions & Permissions.MANAGE_CHANNELS) !== 0n
		);
	}

	private async promoteLocked(params: PromoteParams, guildId: GuildID): Promise<PromoteThreadResponse> {
		const {channelData} = this.ctx.channelRepository;
		let channel = await channelData.findUnique(params.channelId, {fresh: true});
		if (!channel || channel.guildId !== guildId) throw new UnknownChannelError();
		let journal = await this.promotions.get(channel.id);
		if (!channel.isThread() && channel.promotionId === null) throw new InvalidChannelTypeError();
		const guild = await this.ctx.guildRepository.findUnique(guildId);
		const flexibleNames = guild?.features.has(GuildFeatures.TEXT_CHANNEL_FLEXIBLE_NAMES) ?? false;
		const fallbackName = channel.promotionSourceThreadName ?? channel.name ?? 'promoted-thread';
		const defaultName = flexibleNames ? fallbackName : slugifyDefaultChannelName(fallbackName);
		const rawName = params.body.name === undefined ? defaultName : params.body.name;
		const parsedName = (flexibleNames ? GeneralChannelNameType : ChannelNameType).safeParse(rawName);
		if (!parsedName.success)
			throw inputValidationErrorFromZodIssues(
				parsedName.error.issues.map((issue) => ({...issue, path: ['name', ...issue.path]})),
			);
		const name = parsedName.data;
		const idempotencyKey = params.body.idempotency_key.toLowerCase();
		const categoryId = params.body.category_id ? createChannelID(BigInt(params.body.category_id)) : null;
		// A promotion interrupted mid-flight (e.g. crashed between the channel CAS and publishing) can be
		// resumed by the original promoter with the same key, or by a guild admin holding MANAGE_CHANNELS
		// with a fresh key, so a crash never strands the journal.
		const canResumeAsAdmin =
			journal !== null &&
			journal.phase !== 'published' &&
			journal.actor_id !== params.user.id &&
			(await this.hasGuildPromotionAuthority(guildId, params.user.id));
		if (
			journal &&
			!canResumeAsAdmin &&
			(journal.idempotency_key.toLowerCase() !== idempotencyKey ||
				journal.actor_id !== params.user.id ||
				journal.name !== name ||
				journal.category_id !== categoryId)
		) {
			throw new ThreadPromotionConflictError();
		}
		if (channel.isThread()) {
			const auth = await this.authenticate(params, channel.id);
			const {thread} = auth;
			if (!thread || !auth.guild) throw new UnknownChannelError();
			const guildPermissions = await this.ctx.gatewayService.getUserPermissions({guildId, userId: params.user.id});
			if (canPromoteThread({...thread.actor, guildPermissions}) !== null) throw new MissingPermissionsError();
			thread.enforceMfa(Permissions.MANAGE_CHANNELS);
			const prepared = await this.prepare(params, auth, thread, guildId, name, categoryId);
			if (!journal) {
				journal = {
					thread_id: channel.id,
					promotion_id: await this.ctx.snowflakeService.generate(),
					idempotency_key: idempotencyKey,
					actor_id: params.user.id,
					name,
					category_id: categoryId,
					reason: params.auditLogReason,
					member_ids: new Set(prepared.members.map((member) => member.userId)),
					settings_member_ids: new Set(
						prepared.members
							.filter((member) => prepared.eligibleMembers.has(member.userId))
							.map((member) => member.userId),
					),
					source_parent_name: thread.parent.name,
					source_parent_last_message_id: null,
					starter_row: null,
					source_parent_updated:
						thread.parent.isThreadOnly() && thread.parent.lastMessageId === channelIdToMessageId(channel.id),
					phase: 'prepared',
				};
				if (!(await this.promotions.claim(journal))) throw new ThreadPromotionInProgressError();
			}
			if (prepared.sourceMessageId !== null && journal.starter_row == null) {
				journal.starter_row = await this.stageStarter(channel.id, thread.parent.id, prepared.sourceMessageId);
			}
			const newRow = {
				...channel.toRow(),
				type: ChannelTypes.GUILD_TEXT,
				parent_id: categoryId,
				name,
				position: getNextGlobalChannelPosition(ChannelTypes.GUILD_TEXT, categoryId, prepared.channels),
				owner_id: null,
				last_message_id: channel.lastMessageId ?? prepared.starterId,
				nsfw: channel.isNsfw || thread.parent.isNsfw || (prepared.category?.isNsfw ?? false) ? true : null,
				content_warning_level: Math.max(channel.contentWarningLevel, thread.parent.contentWarningLevel),
				content_warning_text: channel.contentWarningText ?? thread.parent.contentWarningText,
				permission_overwrites: prepared.overwrites,
				promotion_id: journal.promotion_id,
				promotion_source_parent_id: thread.parent.id,
				promotion_source_message_id: prepared.sourceMessageId,
				promotion_source_thread_type: thread.state.type as 10 | 11 | 12,
				promotion_starter_message_id: prepared.starterId,
				promotion_at: new Date(),
				promotion_acl_independent: thread.state.isPrivate,
				promotion_source_thread_name: channel.name,
				promotion_actor_id: params.user.id,
			};
			if (!(await channelData.promoteThreadRow(channel, newRow))) throw new ThreadPromotionInProgressError();
			// The channel row now carries promotion_id: drop any cached read-state channel meta so the
			// promoted flag is observed immediately.
			invalidateReadStateChannelMeta(channel.id);
			channel = await channelData.findUnique(channel.id, {fresh: true});
			if (!channel || channel.promotionId !== journal.promotion_id) throw new ThreadPromotionInProgressError();
		}
		if (!journal || channel.promotionId !== journal.promotion_id || channel.type !== ChannelTypes.GUILD_TEXT) {
			throw new ThreadPromotionConflictError();
		}
		if (journal.phase !== 'published') await this.finish(params, guildId, channel, journal);
		const auth = await this.authenticate(params, channel.id);
		const response = await this.mapChannel(auth.channel, params);
		const source = await getThreadPromotionSource(this.ctx.channelAuth, auth.channel, params.user.id, params.viewer);
		return {
			status: 'promoted',
			channel_id: response.id,
			channel: source ? {...response, thread_promotion_source: source} : response,
			...(source ? {source} : {}),
		};
	}

	private async prepare(
		params: PromoteParams,
		auth: AuthenticatedChannel,
		thread: AuthenticatedThread,
		guildId: GuildID,
		name: string,
		categoryId: ChannelID | null,
	) {
		const {channelData, threads, messages} = this.ctx.channelRepository;
		const [channels, members, guildMembers, roles] = await Promise.all([
			channelData.listGuildChannels(guildId, 'complete'),
			threads.listMembers(auth.channel.id, {limit: MAX_THREAD_MEMBERS}),
			this.ctx.guildRepository.listMembers(guildId),
			this.ctx.guildRepository.listRoles(guildId),
		]);
		const category =
			categoryId === null
				? null
				: channels.find(({id, type}) => id === categoryId && type === ChannelTypes.GUILD_CATEGORY);
		if (categoryId !== null && !category) {
			throw InputValidationError.fromCode('category_id', ValidationErrorCodes.INVALID_PARENT_CHANNEL);
		}
		if (
			categoryId !== null &&
			!(await this.ctx.gatewayService.checkPermission({
				guildId,
				channelId: categoryId,
				userId: params.user.id,
				permission: Permissions.MANAGE_CHANNELS,
			}))
		) {
			throw new MissingPermissionsError();
		}
		const limitConfig = this.ctx.limitConfigService.getConfigSnapshot();
		const limitCtx = createLimitMatchContext({user: null, guildFeatures: auth.guild?.features ?? null});
		const maxChannels = resolveLimitSafe(limitConfig, limitCtx, 'max_guild_channels', MAX_GUILD_CHANNELS, 'guild');
		const maxCategory = resolveLimitSafe(
			limitConfig,
			limitCtx,
			'max_channels_per_category',
			MAX_CHANNELS_PER_CATEGORY,
			'guild',
		);
		if (channels.length >= maxChannels) throw new MaxGuildChannelsError(maxChannels);
		if (categoryId !== null && channels.filter((channel) => channel.parentId === categoryId).length >= maxCategory) {
			throw new MaxCategoryChannelsError(maxCategory);
		}
		const ownedNames = new Set<string>();
		await mapWithConcurrency(
			channels.filter(
				(channel) =>
					channel.id !== auth.channel.id &&
					channel.parentId === categoryId &&
					TEXT_LIKE_CHANNEL_TYPES.has(channel.type),
			),
			8,
			async (channel) => {
				if (
					channel.name &&
					(await this.ctx.gatewayService.checkPermission({
						guildId,
						channelId: channel.id,
						userId: params.user.id,
						permission: Permissions.VIEW_CHANNEL,
					}))
				)
					ownedNames.add(channel.name.toLowerCase());
			},
		);
		if (ownedNames.has(name.toLowerCase())) {
			const suggestions: Array<string> = [];
			for (let suffix = 2; suggestions.length < 3; suffix++) {
				const ending = `-${suffix}`;
				const candidate = `${[...name].slice(0, 100 - ending.length).join('')}${ending}`;
				if (!ownedNames.has(candidate.toLowerCase())) suggestions.push(candidate);
			}
			throw new ThreadPromotionNameConflictError(suggestions);
		}
		contentModerationService.scanText(name, {
			userId: params.user.id,
			guildId,
			channelId: auth.channel.id,
			messageId: null,
			surface: 'profile_field',
		});
		const {overwrites, eligibleMembers} = planThreadPromotionPermissions({
			guildId,
			ownerId: createUserID(BigInt(auth.guild!.owner_id)),
			actorId: params.user.id,
			isPrivate: thread.state.isPrivate,
			parent: thread.parent.toRow().permission_overwrites ?? new Map(),
			category: category ? (category.toRow().permission_overwrites ?? new Map()) : null,
			members: guildMembers,
			roles: new Map(roles.map((role) => [role.id, role.permissions])),
			joined: new Set(members.map((member) => member.userId)),
			now: new Date(),
		});
		const timelineId = channelIdToMessageId(auth.channel.id);
		const sourceMessageId =
			thread.state.hasStarter && !thread.parent.isThreadOnly() ? (thread.state.sourceMessageId ?? timelineId) : null;
		const starterId =
			sourceMessageId || (thread.state.hasStarter && (await messages.getMessage(auth.channel.id, timelineId)))
				? timelineId
				: null;
		return {category, channels, members, eligibleMembers, overwrites, sourceMessageId, starterId};
	}

	private async finish(
		params: PromoteParams,
		guildId: GuildID,
		channel: Channel,
		journal: ThreadPromotionRow,
	): Promise<void> {
		const {channelData, threads} = this.ctx.channelRepository;
		const parentId = channel.promotionSourceParentId;
		const threadType = channel.promotionSourceThreadType;
		if (parentId === null || threadType === null) throw new ThreadPromotionSourceUnavailableError();
		const sourceMessageId = channel.promotionSourceMessageId;
		let canonical = channel;
		let parentLastMessageId = journal.source_parent_last_message_id;
		if (journal.phase === 'prepared') {
			if (sourceMessageId !== null) {
				await this.materializeStarter(channel, journal.starter_row);
				if (!(await this.promotions.link(parentId, sourceMessageId, channel.id))) {
					throw new ThreadPromotionConflictError();
				}
			}
			const state = await threads.getState(channel.id);
			const members = await threads.listMembers(channel.id, {limit: MAX_THREAD_MEMBERS});
			await mapWithConcurrency(
				members.filter((member) => journal.settings_member_ids?.has(member.userId)),
				8,
				(member) => this.migrateSettings(channel, guildId, member),
			);
			await threads.detachPromotedThread(channel.id, guildId, parentId, threadType, state);
			await this.ctx.archiveQueue.remove(guildId, channel.id);
			queueThreadSearchDocumentDeletion([channel.id]);
			const parent = await channelData.findUnique(parentId, {fresh: true});
			if (parent?.isThreadOnly()) {
				const children = await threads.listParentThreads(parentId);
				const sorted = children.map(({threadId}) => threadId).sort((a, b) => (a < b ? 1 : -1));
				let next: MessageID | null = null;
				for (const id of sorted) {
					if (await threads.findCanonicalThread(id, {parentId, guildId})) {
						next = channelIdToMessageId(id);
						break;
					}
				}
				await threads.revertParentLastMessageId(parentId, channel.id, next);
			}
			if (parent) {
				const children = await threads.listParentThreads(parentId);
				await threads.patchParentConfig(guildId, parentId, {has_threads: children.length > 0});
			}
			await channelData.indexPromotedChannel(channel, guildId);
			canonical = (await channelData.findUnique(channel.id, {fresh: true})) ?? channel;
			if (journal.source_parent_updated) {
				parentLastMessageId = (await channelData.findUnique(parentId, {fresh: true}))?.lastMessageId ?? null;
			}
			await this.promotions.markDetached(channel.id, parentLastMessageId);
		}
		const response = await this.mapChannel(canonical, params);
		await dispatchThreadPromotion(this.ctx.gatewayService, {
			guild_id: guildId.toString(),
			channel_id: channel.id.toString(),
			promotion_id: journal.promotion_id.toString(),
			channel: response,
			source: {
				parent_id: parentId.toString(),
				parent_message_id: sourceMessageId?.toString() ?? null,
				thread_type: threadType,
				parent_name: journal.source_parent_name,
				thread_name: channel.promotionSourceThreadName,
				promoter_id: journal.actor_id.toString(),
				member_ids: [...(journal.member_ids ?? [])].map(String),
			},
			source_parent_update: journal.source_parent_updated
				? {
						id: parentId.toString(),
						guild_id: guildId.toString(),
						last_message_id: parentLastMessageId?.toString() ?? null,
					}
				: null,
		});
		await this.ctx.guildAuditLogService.createLog({
			guildId,
			userId: journal.actor_id,
			actionType: AuditLogActionType.THREAD_PROMOTE,
			logId: journal.promotion_id,
			targetId: channel.id.toString(),
			auditLogReason: journal.reason,
			changes: this.promotionAuditChanges({
				threadType,
				threadName: channel.promotionSourceThreadName,
				parentId,
				response,
			}),
			metadata: {
				promotion_id: journal.promotion_id.toString(),
				source_parent_id: parentId.toString(),
				...(sourceMessageId !== null ? {source_message_id: sourceMessageId.toString()} : {}),
			},
			threadScoped: true,
		});
		await this.promotions.setPhase(channel.id, 'published');
	}

	// computeChanges drops unchanged keys; an unrenamed promotion must still record the channel name so the entry
	// keeps naming the channel after a later rename or delete.
	private promotionAuditChanges(params: {
		threadType: number;
		threadName: string | null | undefined;
		parentId: ChannelID;
		response: {type: number; name?: string | null; parent_id?: string | null};
	}): GuildAuditLogChange {
		const {threadType, threadName, parentId, response} = params;
		const changes = this.ctx.guildAuditLogService.computeChanges(
			{type: threadType, name: threadName, parent_id: parentId.toString()},
			{type: response.type, name: response.name, parent_id: response.parent_id},
		);
		if (changes.some((change) => change.key === 'name') || response.name == null) return changes;
		return [...changes, {key: 'name', new_value: response.name}];
	}

	private async stageStarter(channelId: ChannelID, parentId: ChannelID, sourceMessageId: MessageID): Promise<Buffer> {
		const {messages} = this.ctx.channelRepository;
		const {storageService, snowflakeService} = this.ctx;
		const messageId = channelIdToMessageId(channelId);
		const copiedKeys: Array<string> = [];
		try {
			return await new MessageWriteLock(this.ctx.cacheService, messages).withFreshMessage(
				parentId,
				sourceMessageId,
				async (source) => {
					const row = source?.toRow();
					const cloneMedia = async (
						attachments: NonNullable<typeof source>['attachments'],
						embeds: Array<MessageEmbed> | null,
					) => {
						const copies = await cloneAttachments(
							attachments,
							parentId,
							channelId,
							storageService,
							snowflakeService,
							copiedKeys,
						);
						if (copies.length !== attachments.length) throw new ThreadPromotionSourceUnavailableError();
						if (embeds)
							await cloneOwnedEmbedAttachments(
								embeds,
								parentId,
								channelId,
								storageService,
								snowflakeService,
								copiedKeys,
							);
						return copies.length > 0 ? copies : null;
					};
					const attachments = await cloneMedia(source?.attachments ?? [], row?.embeds ?? null);
					for (const [index, snapshot] of (row?.message_snapshots ?? []).entries()) {
						snapshot.attachments = await cloneMedia(
							source?.messageSnapshots[index]?.attachments ?? [],
							snapshot.embeds,
						);
					}
					const starter: MessageRow = {
						channel_id: channelId,
						bucket: makeBucket(messageId),
						message_id: messageId,
						author_id: row?.author_id ?? SYSTEM_USER_ID,
						type: row?.type === MessageTypes.REPLY ? MessageTypes.REPLY : MessageTypes.DEFAULT,
						content: starterContent(row ?? null),
						webhook_id: row?.webhook_id ?? null,
						webhook_name: row?.webhook_name ?? null,
						webhook_avatar_hash: row?.webhook_avatar_hash ?? null,
						edited_timestamp: row?.edited_timestamp ?? null,
						pinned_timestamp: null,
						flags: (row?.flags ?? 0) & PRESERVED_STARTER_FLAGS,
						mention_everyone: row?.mention_everyone ?? false,
						mention_users: row?.mention_users ?? null,
						mention_roles: row?.mention_roles ?? null,
						mention_channels: row?.mention_channels ?? null,
						attachments,
						embeds: row?.embeds ?? null,
						poll: null,
						sticker_items: row?.sticker_items ?? null,
						message_reference: row?.message_reference ?? null,
						message_snapshots: row?.message_snapshots ?? null,
						call: null,
						has_reaction: false,
						version: 1,
						promotion_origin_copy: true,
					};
					// Persist the exact captured data before changing channel type so a replay can
					// materialize the starter even if the original message is edited or removed.
					const serialized = serialize(starter);
					await this.promotions.stageStarter(channelId, serialized);
					return serialized;
				},
			);
		} catch (error) {
			// Always delete this attempt's cloned CDN objects: they are not referenced by any stored
			// starter blob (a blob is only persisted after all clones succeeded), so keeping them would
			// leak storage on every retry, including retries where an earlier attempt already staged one.
			await Promise.allSettled(copiedKeys.map((key) => storageService.deleteObject(Config.s3.buckets.cdn, key)));
			throw error;
		}
	}

	private async materializeStarter(channel: Channel, prepared: Buffer | null): Promise<void> {
		const {messages} = this.ctx.channelRepository;
		const messageId = channelIdToMessageId(channel.id);
		const current = await messages.getMessage(channel.id, messageId);
		if (current && !current.promotionOriginCopy) throw new ThreadPromotionSourceUnavailableError();
		if (!current && !prepared) throw new ThreadPromotionSourceUnavailableError();
		const row: MessageRow = current?.toRow() ?? deserialize(prepared!);
		const copy = await messages.upsertMessage(row, current?.toRow() ?? null);
		const search = getMessageSearchService();
		if (search) {
			const author = copy.authorId === null ? null : await this.ctx.userRepository.findUnique(copy.authorId);
			runSearchWrite(
				'Failed to index promoted thread starter in search',
				() => search.indexMessage(copy, author?.isBot),
				{
					key: `message:${messageSearchKey(copy)}`,
					context: {messageId: copy.id, channelId: copy.channelId},
				},
			);
		}
	}

	private async migrateSettings(channel: Channel, guildId: GuildID, member: ThreadMember): Promise<void> {
		const notifications = notificationsFromThreadFlags(member.flags);
		if (notifications === UserNotificationSettings.INHERIT && !member.muted && member.muteConfig === null) {
			return;
		}
		const settings = await this.ctx.userRepository.mutateGuildSettings(member.userId, guildId, (current) => {
			const row = current?.toRow() ?? defaultUserGuildSettingsRow(member.userId, guildId);
			const overrides = new Map(row.channel_overrides);
			const prior = overrides.get(channel.id);
			overrides.set(channel.id, {
				collapsed: prior?.collapsed ?? false,
				message_notifications: prior?.message_notifications ?? notifications,
				muted: prior?.muted ?? member.muted,
				mute_config: prior ? prior.mute_config : (member.muteConfig?.toMuteConfig() ?? null),
				unread_badges: prior?.unread_badges ?? null,
				flags: prior?.flags ?? null,
			});
			return {...row, channel_overrides: overrides};
		});
		await dispatchUserGuildSettingsUpdate(this.ctx.gatewayService, member.userId, settings);
	}

	private async mapChannel(channel: Channel, params: PromoteParams) {
		const mapped = await mapChannelToResponse({
			channel,
			currentUserId: params.user.id,
			userCacheService: this.ctx.userCacheService,
			requestCache: params.requestCache,
		});
		return PromotedTextChannelResponse.parse(mapped);
	}
}

function starterContent(row: MessageRow | null): string | null {
	if (!row) return 'Original message was deleted.';
	return row.content || (row.poll ? pollAsText(row.poll) : row.content);
}

// Votes and poll expiries belong to the original message, which keeps the poll in the parent channel, so the copy
// in the promoted channel only shows what was asked.
function pollAsText(poll: MessagePoll): string {
	const [question, ...answers] = [poll.question, ...(poll.answers ?? []).map((answer) => answer.poll_media)].map(
		(media) => [media?.emoji?.id ? null : media?.emoji?.name, media?.text].filter(Boolean).join(' '),
	);
	return [question, ...answers.filter(Boolean).map((answer) => `- ${answer}`)].filter(Boolean).join('\n');
}

function slugifyDefaultChannelName(raw: string): string {
	const slug = raw
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '-')
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/-{2,}/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 100);
	return slug.length > 0 ? slug : 'promoted-thread';
}
