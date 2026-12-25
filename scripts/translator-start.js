// The beginning of the translation engine's worker, copied beside it (copy-vad-assets.mjs) and started
// by src/services/localTranslator.ts. The engine itself stays as published; this only spares memory.
/* global BergamotTranslatorWorker, Module */
importScripts('translator-worker.js');

// All the memory the models need, at once; what of it is not used costs nothing. Beginning small, it
// grew nine times, and each time WebKit held the old and the new one.
Module.INITIAL_MEMORY = Number(new URLSearchParams(location.search).get('mb')) * 1048576;

// The files of a model are copied into that memory: they need not wait for the garbage collector.
const load = BergamotTranslatorWorker.prototype.loadTranslationModel;
BergamotTranslatorWorker.prototype.loadTranslationModel = async function (way, files) {
  await load.call(this, way, files);
  for (const file of [files.model, files.shortlist, ...files.vocabs]) if (file.transfer) file.transfer(0);
};
