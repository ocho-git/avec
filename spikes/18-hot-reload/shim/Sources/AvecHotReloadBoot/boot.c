#include "AvecHotReloadBoot.h"
// Runs when the library is inserted, before the app's main.
__attribute__((constructor)) static void boot(void) { avec_hot_reload_start(); }
