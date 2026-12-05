import type { Lang } from './lib/offers'

const ja = {
  browse: '出品一覧', mine: 'マイ出品', inbox: '受信した申込み', agreements: 'マイ契約', settings: '設定', profile: 'プロフィール',
  homeTitle: 'AI モデルを探す', homeIntro: 'AI Network のモデルを探して、提供者と契約し、チャットで試せます。',
  newOffer: '出品する', editOffer: '出品を編集', back: '出品一覧に戻る', search: 'モデル名・キーワードで検索', all: 'すべて',
  noOffers: '公開されている出品はまだありません。', noMine: 'あなたの出品はまだありません。', noResults: '検索条件に一致する出品がありません。',
  missing: 'ページまたは出品が見つかりません。', days: '日間', perDay: '回 / 日', noName: '表示名なし',
  provider: '提供者', consumer: '利用者', models: '提供モデル', terms: '利用条件', duration: '利用期間（日数）', limit: '1 日あたりの上限（回数）',
  details: '詳細を見る', notes: '補足条件', title: 'タイトル', description: '説明', modelName: 'モデル名', modelDescription: 'モデルの説明',
  tags: 'タグ（カンマ区切り）', offerLanguage: '出品の言語', addModel: 'モデルを追加', removeModel: 'モデルを削除',
  privateRoom: '提供する AI Network の Room ID', roomHelp: 'この端末に保存され、承認後に契約相手へ送られます。モデル名には提供側のモデル ID を入力してください。',
  save: '保存', edit: '編集', remove: '出品を削除', confirmRemove: 'この出品を公開一覧から削除しますか？',
  request: '契約を申し込む', requestHelp: '表示中の条件に署名して、提供者に申込みを送ります。',
  pending: '承認待ち', formed: '締結済み', rejected: '拒否済み', approve: '承認して署名', reject: '拒否',
  noInbox: '受信した申込みはまだありません。', noAgreements: '申し込んだ契約はまだありません。', noMatchingAgreements: 'この状態の契約はありません。',
  pendingHint: '相手との接続が確立すると送信します。提供者の承認をお待ちください。',
  roomWaiting: '提供者からの Room ID を待っています。', configureRoom: '出品を編集して Room ID を設定してください。',
  offerUnavailable: 'この出品は現在利用できません。', snapshot: '申込み時点の利用条件', agreementId: '契約 ID',
  roomId: 'Room ID', tryChat: 'チャットで試す', tryTitle: 'AI チャット試用', prompt: 'メッセージ', send: '送信',
  generating: '応答待ち…', conversation: '会話', reply: 'AI', error: '操作を完了できませんでした。',
  language: '言語', theme: 'テーマ', system: '端末設定に合わせる', light: 'ライト', dark: 'ダーク',
  aiConnection: 'AI 接続', aiHelp: '契約から試す場合は、契約の Room ID と選んだモデルを使います。',
  aiUrl: '接続先', optionalModel: 'モデル ID（空欄で既定）', openTrial: '接続して試す',
  aiConfigHelp: '既に知っている AI Network ルームへの接続設定です。設定は端末に保存されます。',
  displayName: '表示名', identityHelp: 'DID はこのブラウザに保存されています。表示名は出品を公開・編集するときに記録されます。',
  saved: '保存しました。', copy: 'コピー', copied: 'コピーしました。',
  joining: 'P2P 接続中', joined: 'P2P 接続済み', offline: 'P2P オフライン', peers: 'ピア',
  loading: '読み込み中…', invalidRoom: 'Room ID は制御文字を含まない 256 文字以内で入力してください。',
  invalidAiUrl: '接続先を mist-network://<roomId> 形式で入力してください。', missingRoom: '承認するには出品の Room ID が必要です。',
  invalidOffer: 'タイトル・説明・モデル・条件を確認してください。モデル名は重複できません。',
  notOwner: 'この出品は提供者のみが変更できます。', invalidRental: '契約の署名または条件を確認できませんでした。',
  alreadyPending: 'この出品にはすでに承認待ちの申込みがあります。', offerChanged: '出品が更新されました。最新の条件を確認してください。',
  identityInvalid: '保存済みの DID を読み込めませんでした。', noModels: '提供者の既定モデル',
}

const en: typeof ja = {
  browse: 'Browse', mine: 'My offers', inbox: 'Requests', agreements: 'My agreements', settings: 'Settings', profile: 'Profile',
  homeTitle: 'Find an AI model', homeIntro: 'Explore AI Network models, sign an agreement with a provider, and try them in chat.',
  newOffer: 'New offer', editOffer: 'Edit offer', back: 'Back to offers', search: 'Search models or keywords', all: 'All',
  noOffers: 'There are no published offers yet.', noMine: 'You haven’t published an offer yet.', noResults: 'No offers match your search.',
  missing: 'This page or offer could not be found.', days: ' days', perDay: ' requests/day', noName: 'Unnamed',
  provider: 'Provider', consumer: 'Consumer', models: 'Available models', terms: 'Usage terms', duration: 'Duration (days)', limit: 'Daily request limit',
  details: 'View details', notes: 'Additional terms', title: 'Title', description: 'Description', modelName: 'Model name', modelDescription: 'Model description',
  tags: 'Tags (comma-separated)', offerLanguage: 'Offer language', addModel: 'Add model', removeModel: 'Remove model',
  privateRoom: 'AI Network Room ID', roomHelp: 'Saved on this device and sent to the consumer after approval. Enter the provider’s model ID as the model name.',
  save: 'Save', edit: 'Edit', remove: 'Delete offer', confirmRemove: 'Remove this offer from the public catalog?',
  request: 'Request agreement', requestHelp: 'Sign these terms and send your request to the provider.',
  pending: 'Pending', formed: 'Formed', rejected: 'Rejected', approve: 'Approve and sign', reject: 'Reject',
  noInbox: 'You haven’t received any requests yet.', noAgreements: 'You haven’t requested an agreement yet.', noMatchingAgreements: 'There are no agreements with this status.',
  pendingHint: 'The request is sent when the peer connects. The agreement is pending provider approval.',
  roomWaiting: 'Waiting for the Room ID from the provider.', configureRoom: 'Edit the offer to set its Room ID.',
  offerUnavailable: 'This offer is currently unavailable.', snapshot: 'Terms at the time of request', agreementId: 'Agreement ID',
  roomId: 'Room ID', tryChat: 'Try chat', tryTitle: 'Try AI chat', prompt: 'Message', send: 'Send',
  generating: 'Waiting for a reply…', conversation: 'Conversation', reply: 'AI', error: 'The action could not be completed.',
  language: 'Language', theme: 'Theme', system: 'Follow device', light: 'Light', dark: 'Dark',
  aiConnection: 'AI connection', aiHelp: 'When you try a model from an agreement, the chat uses that agreement’s Room ID and the selected model.',
  aiUrl: 'Connection URL', optionalModel: 'Model ID (optional)', openTrial: 'Connect and try',
  aiConfigHelp: 'Use a room you already know. These settings are stored on this device.',
  displayName: 'Display name', identityHelp: 'Your DID is stored in this browser. Your display name is recorded when you publish or edit an offer.',
  saved: 'Saved.', copy: 'Copy', copied: 'Copied.',
  joining: 'Connecting to P2P', joined: 'P2P connected', offline: 'P2P offline', peers: 'peers',
  loading: 'Loading…', invalidRoom: 'Enter a Room ID of up to 256 characters without control characters.',
  invalidAiUrl: 'Enter a connection URL in the form mist-network://<roomId>.', missingRoom: 'Set the offer’s Room ID before approving.',
  invalidOffer: 'Check the title, description, models, and terms. Model names must be unique.',
  notOwner: 'Only the provider can change this offer.', invalidRental: 'The agreement signatures or terms could not be verified.',
  alreadyPending: 'You already have a pending request for this offer.', offerChanged: 'The offer has changed. Review the latest terms.',
  identityInvalid: 'The stored DID could not be loaded.', noModels: 'Provider default model',
}

export type Messages = typeof ja
export const messages: Record<Lang, Messages> = { ja, en }

export function errorText(t: Messages, error: unknown) {
  const code = error instanceof Error ? error.message : ''
  const known = ['invalidOffer', 'notOwner', 'offerChanged', 'offerUnavailable', 'invalidRental', 'alreadyPending',
    'missingRoom', 'invalidRoom', 'invalidAiUrl', 'identityInvalid']
  return known.includes(code) ? t[code as keyof Messages] : t.error
}
