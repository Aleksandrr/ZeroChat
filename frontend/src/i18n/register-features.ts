/**
 * Точка регистрации словарных фич (сплит-итерация §10.2, build 10).
 *
 * Импортируется чанками роутов (auth / index / chat.$chatId) как
 * side-effect: к моменту рендера любого экрана весь словарь фич
 * зарегистрирован, t() остаётся синхронным. Eager-граф (contexts/lib)
 * использует только ядро — ru-core.
 */

import { registerMessages } from './index';
import { ruFeatures } from './ru-features';
import { ruFeaturesAttachments } from './ru-features-attachments';
import { ruFeaturesAuth } from './ru-features-auth';
import { ruFeaturesChat } from './ru-features-chat';
import { ruFeaturesSettings } from './ru-features-settings';

registerMessages(ruFeatures);
registerMessages(ruFeaturesAttachments);
registerMessages(ruFeaturesAuth);
registerMessages(ruFeaturesChat);
registerMessages(ruFeaturesSettings);
