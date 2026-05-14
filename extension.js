import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import { SETTINGS_KEYS } from './constants.js';

const EXTENSION_NAME = 'Extract Text';

export default class ExtractTextExtension extends Extension {
  enable() {
    this._settings = this.getSettings();
    this._indicator = null;
    this._selectionOverlay = null;
    this._activeProcess = null;
    this._isRunning = false;
    this._settingsSignals = [];

    this._settingsSignals.push(
      this._settings.connect(`changed::${SETTINGS_KEYS.showIndicator}`, () => this._syncIndicator()),
      this._settings.connect(`changed::${SETTINGS_KEYS.shortcut}`, () => this._rebindShortcut()),
    );

    this._syncIndicator();
    this._bindShortcut();
  }

  disable() {
    Main.wm.removeKeybinding(SETTINGS_KEYS.shortcut);

    for (const signalId of this._settingsSignals ?? [])
      this._settings?.disconnect(signalId);
    this._settingsSignals = [];

    this._indicator?.destroy();
    this._indicator = null;

    this._destroySelectionOverlay();

    if (this._activeProcess) {
      this._activeProcess.force_exit();
      this._activeProcess = null;
    }

    this._settings = null;
    this._isRunning = false;
  }

  _syncIndicator() {
    const shouldShow = this._settings.get_boolean(SETTINGS_KEYS.showIndicator);

    if (shouldShow && !this._indicator) {
      this._indicator = new PanelMenu.Button(0.0, EXTENSION_NAME, false);
      const iconPath = GLib.build_filenamev([this.path, 'icons', 'extract-text-symbolic.svg']);
      this._indicator.add_child(new St.Icon({
        gicon: Gio.icon_new_for_string(iconPath),
        style_class: 'system-status-icon',
      }));
      this._indicator.connect('button-release-event', () => {
        this._startCapture();
        return Clutter.EVENT_STOP;
      });
      Main.panel.addToStatusArea('extract-text', this._indicator);
    } else if (!shouldShow && this._indicator) {
      this._indicator.destroy();
      this._indicator = null;
    }
  }

  _bindShortcut() {
    Main.wm.addKeybinding(
      SETTINGS_KEYS.shortcut,
      this._settings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
      () => this._startCapture(),
    );
  }

  _rebindShortcut() {
    Main.wm.removeKeybinding(SETTINGS_KEYS.shortcut);
    this._bindShortcut();
  }

  async _startCapture() {
    if (this._isRunning) {
      this._notify(_('OCR is already running.'));
      return;
    }

    this._isRunning = true;
    let imageFile = null;

    try {
      const [x, y, width, height] = await this._selectArea();
      if (width <= 0 || height <= 0)
        return;

      imageFile = Gio.File.new_tmp('extract-text-XXXXXX.png')[0];
      await this._captureScreenshot(imageFile, x, y, width, height);

      if (this._isFileEmpty(imageFile)) {
        this._notify(_('No screenshot data was captured.'));
        return;
      }

      const result = await this._runOcrHelper(imageFile.get_path());
      const text = (result.text ?? '').trim();

      if (!text) {
        this._notify(_('No text found in the selected region.'));
        return;
      }

      const outputMode = this._settings.get_string(SETTINGS_KEYS.outputMode);
      let savedPath = null;

      if (outputMode === 'clipboard' || outputMode === 'both')
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);

      if (outputMode === 'file' || outputMode === 'both')
        savedPath = this._saveTextFile(text, result);

      if (outputMode === 'file')
        this._notify(_('Text saved.'), savedPath);
      else if (outputMode === 'both')
        this._notify(_('Text copied and saved.'), savedPath);
      else
        this._notify(_('Text copied to clipboard.'));
    } catch (error) {
      this._notify(_('OCR failed.'), error.message);
      logError(error, `${EXTENSION_NAME}: OCR failed`);
    } finally {
      if (imageFile)
        await this._deleteFile(imageFile);
      this._isRunning = false;
    }
  }

  _selectArea() {
    return new Promise(resolve => {
      let startX = 0;
      let startY = 0;
      let isDrawing = false;
      const signalIds = [];

      const cleanup = () => {
        for (const [actor, signalId] of signalIds)
          actor.disconnect(signalId);

        global.display.set_cursor(Meta.Cursor.DEFAULT);
        this._destroySelectionOverlay();
      };

      global.display.set_cursor(Meta.Cursor.CROSSHAIR);

      const fullOverlay = new St.Widget({
        style: 'background-color: rgba(0, 0, 0, 0.38);',
        x: 0,
        y: 0,
        width: global.screen_width,
        height: global.screen_height,
      });

      const captureActor = new St.Widget({
        reactive: true,
        can_focus: true,
        x: 0,
        y: 0,
        width: global.screen_width,
        height: global.screen_height,
      });

      const selectionActor = new St.Widget({
        style: 'border: 2px solid #ffffff; background-color: rgba(255,255,255,0.05);',
        visible: false,
      });

      Main.uiGroup.add_child(fullOverlay);
      Main.uiGroup.add_child(captureActor);
      Main.uiGroup.add_child(selectionActor);

      const grab = Main.pushModal(captureActor);
      if (!grab) {
        fullOverlay.destroy();
        captureActor.destroy();
        selectionActor.destroy();
        global.display.set_cursor(Meta.Cursor.DEFAULT);
        resolve([0, 0, 0, 0]);
        return;
      }

      this._selectionOverlay = {
        grab,
        actors: [fullOverlay, captureActor, selectionActor],
      };
      captureActor.grab_key_focus();

      signalIds.push([
        captureActor,
        captureActor.connect('button-press-event', (_actor, event) => {
          [startX, startY] = event.get_coords();
          isDrawing = true;
          selectionActor.set_position(startX, startY);
          selectionActor.set_size(0, 0);
          selectionActor.show();
          return Clutter.EVENT_STOP;
        }),
      ]);

      signalIds.push([
        captureActor,
        captureActor.connect('motion-event', (_actor, event) => {
          if (!isDrawing)
            return Clutter.EVENT_PROPAGATE;

          const [currentX, currentY] = event.get_coords();
          const x = Math.min(startX, currentX);
          const y = Math.min(startY, currentY);
          const width = Math.abs(currentX - startX);
          const height = Math.abs(currentY - startY);

          selectionActor.set_position(x, y);
          selectionActor.set_size(width, height);
          return Clutter.EVENT_STOP;
        }),
      ]);

      signalIds.push([
        captureActor,
        captureActor.connect('button-release-event', (_actor, event) => {
          if (!isDrawing) {
            cleanup();
            resolve([0, 0, 0, 0]);
            return Clutter.EVENT_STOP;
          }

          const [currentX, currentY] = event.get_coords();
          const x = Math.round(Math.min(startX, currentX));
          const y = Math.round(Math.min(startY, currentY));
          const width = Math.round(Math.abs(currentX - startX));
          const height = Math.round(Math.abs(currentY - startY));

          cleanup();
          resolve([x, y, width, height]);
          return Clutter.EVENT_STOP;
        }),
      ]);

      signalIds.push([
        captureActor,
        captureActor.connect('key-press-event', (_actor, event) => {
          if (event.get_key_symbol() === Clutter.KEY_Escape) {
            cleanup();
            resolve([0, 0, 0, 0]);
            return Clutter.EVENT_STOP;
          }
          return Clutter.EVENT_PROPAGATE;
        }),
      ]);
    });
  }

  _destroySelectionOverlay() {
    if (!this._selectionOverlay)
      return;

    const { grab, actors } = this._selectionOverlay;
    try {
      Main.popModal(grab);
    } catch (error) {
      logError(error, `${EXTENSION_NAME}: failed to pop modal`);
    }

    for (const actor of actors) {
      try {
        Main.uiGroup.remove_child(actor);
      } catch (_) {
        // The actor can already be detached during extension shutdown.
      }
      actor.destroy();
    }

    this._selectionOverlay = null;
  }

  _captureScreenshot(file, x, y, width, height) {
    const screenshot = new Shell.Screenshot();
    const outputStream = file.replace(
      null,
      false,
      Gio.FileCreateFlags.REPLACE_DESTINATION,
      null,
    );

    return new Promise((resolve, reject) => {
      screenshot.screenshot_area(x, y, width, height, outputStream, (_obj, result) => {
        try {
          screenshot.screenshot_area_finish(result);
          outputStream.close(null);
          resolve();
        } catch (error) {
          outputStream.close(null);
          reject(error);
        }
      });
    });
  }

  _runOcrHelper(imagePath) {
    const helperPath = GLib.build_filenamev([this.path, 'ocr_helper.py']);
    const venvPythonPath = GLib.build_filenamev([this.path, '.venv', 'bin', 'python3']);
    const pythonCommand = GLib.file_test(venvPythonPath, GLib.FileTest.EXISTS)
      ? venvPythonPath
      : 'python3';
    const args = [
      pythonCommand,
      helperPath,
      '--image', imagePath,
      '--backend', this._settings.get_string(SETTINGS_KEYS.backend),
      '--lang', this._settings.get_string(SETTINGS_KEYS.languageProfile),
      '--scale', String(this._settings.get_int(SETTINGS_KEYS.preprocessScale)),
      '--min-confidence', String(this._settings.get_double(SETTINGS_KEYS.minConfidence)),
    ];

    return new Promise((resolve, reject) => {
      let timedOut = false;
      let timeoutId = 0;

      try {
        const proc = Gio.Subprocess.new(
          args,
          Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        );

        this._activeProcess = proc;
        timeoutId = GLib.timeout_add_seconds(
          GLib.PRIORITY_DEFAULT,
          this._settings.get_int(SETTINGS_KEYS.timeoutSeconds),
          () => {
            timedOut = true;
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
          },
        );

        proc.communicate_utf8_async(null, null, (_proc, result) => {
          if (timeoutId)
            GLib.source_remove(timeoutId);
          this._activeProcess = null;

          try {
            const [, stdout, stderr] = proc.communicate_utf8_finish(result);
            if (timedOut) {
              reject(new Error(_('OCR timed out. Try a smaller region or lower scale.')));
              return;
            }

            if (!proc.get_successful()) {
              let message = stderr?.trim() || stdout?.trim() || _('The OCR helper exited with an error.');
              try {
                const payload = JSON.parse(stdout);
                message = payload.error || payload.install_hint || message;
              } catch (_) {
                // Keep the process error text.
              }
              reject(new Error(message));
              return;
            }

            const payload = JSON.parse(stdout);
            if (!payload.ok) {
              reject(new Error(payload.error || _('The OCR helper did not return text.')));
              return;
            }

            resolve(payload);
          } catch (error) {
            reject(error);
          }
        });
      } catch (error) {
        if (timeoutId)
          GLib.source_remove(timeoutId);
        this._activeProcess = null;
        reject(error);
      }
    });
  }

  _saveTextFile(text, result) {
    const directory = this._getSaveDirectory();
    const folder = Gio.File.new_for_path(directory);
    if (!folder.query_exists(null))
      folder.make_directory_with_parents(null);

    const timestamp = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
    const outputPath = GLib.build_filenamev([directory, `extracted-text-${timestamp}.txt`]);
    const header = [
      `Backend: ${result.backend}`,
      `Language: ${result.language}`,
      `Confidence threshold: ${this._settings.get_double(SETTINGS_KEYS.minConfidence)}`,
      '',
    ].join('\n');

    const file = Gio.File.new_for_path(outputPath);
    const data = new TextEncoder().encode(`${header}${text}\n`);
    file.replace_contents(data, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    return outputPath;
  }

  _getSaveDirectory() {
    let directory = this._settings.get_string(SETTINGS_KEYS.saveDirectory).trim();
    if (!directory) {
      const picturesDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ?? GLib.get_home_dir();
      return GLib.build_filenamev([picturesDir, 'Screenshots']);
    }

    if (directory === '~')
      return GLib.get_home_dir();

    if (directory.startsWith('~/'))
      return GLib.build_filenamev([GLib.get_home_dir(), directory.slice(2)]);

    if (!GLib.path_is_absolute(directory))
      return GLib.build_filenamev([GLib.get_home_dir(), directory]);

    return directory;
  }

  async _deleteFile(file) {
    if (!file.query_exists(null))
      return;

    await new Promise(resolve => {
      file.delete_async(GLib.PRIORITY_DEFAULT, null, (_file, result) => {
        try {
          file.delete_finish(result);
        } catch (error) {
          logError(error, `${EXTENSION_NAME}: failed to delete temporary file`);
        }
        resolve();
      });
    });
  }

  _isFileEmpty(file) {
    return file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size() === 0;
  }

  _notify(title, message = null) {
    if (!this._settings?.get_boolean(SETTINGS_KEYS.showNotifications))
      return;

    Main.notify(title, message);
  }
}
