/**
 * The kernel's MCP server as a library, for a host that carries the
 * messages itself: a web page's worker, a test, another transport. The
 * stdio command (`bin.ts`, `main.ts`) is one such host. Nothing here
 * touches a file system or a Node module: the host supplies the few
 * things that differ (`Session.save`, `writeExport`, `encodePng`).
 *
 *     const session: Session = { scene: new Scene(), path: 'scene.json', editable: true, save, writeExport, encodePng };
 *     const server = createServer(session);
 *     const response = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
 */
export { createServer, INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from './server';
export type { ServerSetup } from './server';
export { McpServer, PROTOCOL_VERSIONS } from './protocol';
export type { IdsNow, JsonRpcMessage, JsonRpcNotification, JsonRpcResponse, ToolContent, ToolResult } from './protocol';
export { Scene, MODEL_NAME, SCENE_FORMAT, SCENE_FORMAT_VERSION, UNITS, METERS_PER_UNIT } from './scene';
export type { NamedModel, SceneFile, Units } from './scene';
export { Model, BODY_NAME, MODEL_FORMAT, MODEL_FORMAT_VERSION } from './scene';
export type { Body, ModelFile } from './scene';
export { encodePng, renderImage, VIEWS } from './render';
export type { Raster, RenderBody, RenderModel, RenderOptions, Vec3, ViewName } from './render';
export { sceneOf } from './tools';
export type { Session } from './tools';
