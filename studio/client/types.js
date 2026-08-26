/**
 * Shared shapes for the client. This file is types only — it emits nothing.
 *
 * Everything optional is optional for a reason: the real `data.json` in a live
 * project carries exactly eight keys per generation and none of `seed`,
 * `jobId`, `error` or `reference`, because it predates the CLI that writes
 * them. Anything here that assumed those exist would break on real data.
 */

/**
 * @typedef {Object} Generation
 * @property {string} id
 * @property {string} [title]
 * @property {"generating"|"completed"|"failed"|string} [status]
 * @property {string} [image]
 * @property {string} [prompt]
 * @property {string} [reasoning]
 * @property {string} [timestamp]
 * @property {string} [feedback]
 * @property {number} [seed]
 * @property {string} [jobId]
 * @property {string} [error]
 */

/**
 * @typedef {Object} Room
 * @property {string} id
 * @property {string} [name]
 * @property {number} [priority]
 * @property {string} [reference]
 * @property {string} [notes]
 * @property {Record<string, any>} [currentState]
 * @property {string[]} [openQuestions]
 * @property {Generation[]} generations
 */

/**
 * @typedef {Object} Reaction
 * @property {"favorite"|"pass"} [verdict]
 * @property {string} [note]
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} Project
 * @property {boolean} [ok]
 * @property {string} [error]
 * @property {string} [hint]
 * @property {string|null} [lastUpdated]
 * @property {Room[]} rooms
 * @property {Record<string, any>|null} [designDecisions]
 * @property {{video: any[], audio: any[], unregistered?: string[]}} [media]
 * @property {Record<string, Reaction>} reactions
 * @property {{active: boolean, count: number}} [inFlight]
 */

export {};
