import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { BACKENDS, LANGUAGE_PROFILES, OUTPUT_MODES, SETTINGS_KEYS } from './constants.js';

const genParam = (type, name, ...dflt) =>
  GObject.ParamSpec[type](name, name, name, GObject.ParamFlags.READWRITE, ...dflt);

export default class ExtractTextPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    window.set_default_size(620, 680);

    const page = new Adw.PreferencesPage();
    window.add(page);

    const generalGroup = new Adw.PreferencesGroup({
      title: _('General'),
    });
    page.add(generalGroup);

    generalGroup.add(this._switchRow(
      settings,
      SETTINGS_KEYS.showIndicator,
      _('Show top bar icon'),
      _('Start OCR from the panel indicator.'),
    ));

    generalGroup.add(this._switchRow(
      settings,
      SETTINGS_KEYS.showNotifications,
      _('Show notifications'),
      _('Notify when OCR finishes, saves, or fails.'),
    ));

    const shortcutGroup = new Adw.PreferencesGroup({
      title: _('Shortcut'),
    });
    page.add(shortcutGroup);
    shortcutGroup.add(new ShortcutSettingWidget(
      settings,
      SETTINGS_KEYS.shortcut,
      _('Start region selection'),
      _('Press Backspace to clear the shortcut.'),
    ));

    const ocrGroup = new Adw.PreferencesGroup({
      title: _('OCR'),
    });
    page.add(ocrGroup);

    ocrGroup.add(this._comboRow(
      settings,
      SETTINGS_KEYS.backend,
      _('Backend'),
      _('RapidOCR uses PaddleOCR models through ONNX Runtime and is the lightweight default.'),
      BACKENDS,
    ));

    ocrGroup.add(this._comboRow(
      settings,
      SETTINGS_KEYS.languageProfile,
      _('Language profile'),
      _('Choose the script/language model loaded by the helper process.'),
      LANGUAGE_PROFILES,
    ));

    ocrGroup.add(this._spinRow(
      settings,
      SETTINGS_KEYS.preprocessScale,
      _('Preprocess scale'),
      _('Upscale the selected image before OCR. Higher values can improve tiny text but cost more CPU/RAM.'),
      1,
      4,
      1,
      0,
      'int',
    ));

    ocrGroup.add(this._spinRow(
      settings,
      SETTINGS_KEYS.minConfidence,
      _('Minimum confidence'),
      _('Ignore OCR lines below this score when the backend returns confidence values.'),
      0,
      1,
      0.05,
      2,
      'double',
    ));

    ocrGroup.add(this._spinRow(
      settings,
      SETTINGS_KEYS.timeoutSeconds,
      _('Timeout'),
      _('Stop OCR if a helper process runs too long.'),
      5,
      120,
      5,
      0,
      'int',
    ));

    const outputGroup = new Adw.PreferencesGroup({
      title: _('Output'),
    });
    page.add(outputGroup);

    outputGroup.add(this._comboRow(
      settings,
      SETTINGS_KEYS.outputMode,
      _('Send text to'),
      _('Copy to clipboard, save to a text file, or do both.'),
      OUTPUT_MODES,
    ));

    outputGroup.add(this._entryRow(
      settings,
      SETTINGS_KEYS.saveDirectory,
      _('Save directory'),
      _('Empty uses Pictures/Screenshots. Relative paths are resolved from your home folder.'),
      _('Pictures/Screenshots'),
    ));
  }

  _switchRow(settings, key, title, subtitle) {
    const row = new Adw.ActionRow({ title, subtitle });
    const toggle = new Gtk.Switch({
      active: settings.get_boolean(key),
      halign: Gtk.Align.END,
      valign: Gtk.Align.CENTER,
    });
    settings.bind(key, toggle, 'active', Gio.SettingsBindFlags.DEFAULT);
    row.add_suffix(toggle);
    row.activatable_widget = toggle;
    return row;
  }

  _comboRow(settings, key, title, subtitle, options) {
    const model = new Gtk.StringList();
    for (const option of options)
      model.append(option.label);

    const row = new Adw.ComboRow({ title, subtitle, model });
    const currentValue = settings.get_string(key);
    const selected = options.findIndex(option => option.id === currentValue);
    row.selected = selected >= 0 ? selected : 0;

    row.connect('notify::selected', () => {
      const option = options[row.selected] ?? options[0];
      settings.set_string(key, option.id);
    });

    return row;
  }

  _spinRow(settings, key, title, subtitle, lower, upper, step, digits, type) {
    const adjustment = new Gtk.Adjustment({
      lower,
      upper,
      step_increment: step,
      page_increment: step,
      value: type === 'int' ? settings.get_int(key) : settings.get_double(key),
    });

    const spin = new Gtk.SpinButton({
      adjustment,
      digits,
      numeric: true,
      valign: Gtk.Align.CENTER,
    });

    spin.connect('value-changed', () => {
      if (type === 'int')
        settings.set_int(key, spin.get_value_as_int());
      else
        settings.set_double(key, spin.get_value());
    });

    const row = new Adw.ActionRow({ title, subtitle });
    row.add_suffix(spin);
    row.activatable_widget = spin;
    return row;
  }

  _entryRow(settings, key, title, subtitle, placeholder) {
    const row = new Adw.ActionRow({ title, subtitle });
    const entry = new Gtk.Entry({
      text: settings.get_string(key),
      placeholder_text: placeholder,
      valign: Gtk.Align.CENTER,
      hexpand: true,
    });

    entry.connect('changed', () => settings.set_string(key, entry.get_text()));
    row.add_suffix(entry);
    row.activatable_widget = entry;
    return row;
  }
}

class ShortcutSettingWidget extends Adw.ActionRow {
  static {
    GObject.registerClass({
      Properties: {
        shortcut: genParam('string', 'shortcut', ''),
      },
      Signals: {
        changed: { param_types: [GObject.TYPE_STRING] },
      },
    }, this);
  }

  constructor(settings, key, label, sublabel) {
    super({
      title: label,
      subtitle: sublabel,
      activatable: true,
    });

    this._settings = settings;
    this._key = key;
    this._description = sublabel;

    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      halign: Gtk.Align.CENTER,
      spacing: 6,
    });

    this.shortLabel = new Gtk.ShortcutLabel({
      disabled_text: _('New accelerator...'),
      valign: Gtk.Align.CENTER,
    });
    box.append(this.shortLabel);
    this.add_suffix(box);

    this.connect('activated', this._onActivated.bind(this));
    this.bind_property('shortcut', this.shortLabel, 'accelerator', GObject.BindingFlags.DEFAULT);
    [this.shortcut] = this._settings.get_strv(this._key);
  }

  _onActivated(widget) {
    const controller = new Gtk.EventControllerKey();
    const content = new Adw.StatusPage({
      title: _('New accelerator...'),
      description: this._description,
      icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
    });

    this._editor = new Adw.Window({
      modal: true,
      hide_on_close: true,
      transient_for: widget.get_root(),
      width_request: 480,
      height_request: 320,
      content,
    });

    this._editor.add_controller(controller);
    controller.connect('key-pressed', this._onKeyPressed.bind(this));
    this._editor.present();
  }

  _onKeyPressed(_widget, keyval, keycode, state) {
    let mask = state & Gtk.accelerator_get_default_mod_mask();
    mask &= ~Gdk.ModifierType.LOCK_MASK;

    if (!mask && keyval === Gdk.KEY_Escape) {
      this._editor.close();
      return Gdk.EVENT_STOP;
    }

    if (keyval === Gdk.KEY_BackSpace) {
      this._saveShortcut();
      return Gdk.EVENT_STOP;
    }

    if (!this._isValidBinding(mask, keycode, keyval) || !Gtk.accelerator_valid(keyval, mask))
      return Gdk.EVENT_STOP;

    this._saveShortcut(keyval, keycode, mask);
    return Gdk.EVENT_STOP;
  }

  _saveShortcut(keyval = 0, keycode = 0, mask = 0) {
    this.shortcut = keyval && keycode
      ? Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask)
      : '';

    this.emit('changed', this.shortcut);
    this._settings.set_strv(this._key, this.shortcut ? [this.shortcut] : []);
    this._editor?.destroy();
  }

  _isValidBinding(mask, keycode, keyval) {
    if (mask === 0)
      return false;

    if (mask === Gdk.ModifierType.SHIFT_MASK && keycode !== 0) {
      const isLetter = keyval >= Gdk.KEY_a && keyval <= Gdk.KEY_z;
      const isNumber = keyval >= Gdk.KEY_0 && keyval <= Gdk.KEY_9;
      if (isLetter || isNumber || keyval === Gdk.KEY_space)
        return false;
    }

    return ![
      Gdk.KEY_Home,
      Gdk.KEY_Left,
      Gdk.KEY_Up,
      Gdk.KEY_Right,
      Gdk.KEY_Down,
      Gdk.KEY_Page_Up,
      Gdk.KEY_Page_Down,
      Gdk.KEY_End,
      Gdk.KEY_Tab,
      Gdk.KEY_KP_Enter,
      Gdk.KEY_Return,
      Gdk.KEY_Mode_switch,
    ].includes(keyval);
  }
}
