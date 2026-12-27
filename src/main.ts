import { Notice, Plugin, Modal, App, PluginSettingTab, Setting, TFile } from 'obsidian';


interface AssistantFlowSettings {
    scanFolder: string;
    weeksDepth: number;
    topTags: number;
    reportFolder: string;
    includeInsights: boolean;
}

const DEFAULT_SETTINGS: AssistantFlowSettings = {
    scanFolder: '',
    weeksDepth: 4,
    topTags: 10,
    reportFolder: '',
    includeInsights: true,
};

interface Stats {
    total: number;
    tagCounts: Record<string, number>;
    sortedTags: [string, number][];
    done: number;
    open: number;
    byWeek: Record<number, number>;
    depth: number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
    tag: K,
    attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v));
    }
    return el;
}

function renderBarChart(
    container: HTMLElement,
    data: Record<number, number>,
    depth: number,
    labels: string[]
): void {
    const width = 400;
    const height = 180;
    const padding = { top: 20, right: 10, bottom: 40, left: 30 };
    const chartW = width - padding.left - padding.right;
    const chartH = height - padding.top - padding.bottom;

    const values: number[] = [];
    for (let i = 0; i < depth; i++) values.push(data[i] || 0);
    const max = Math.max(1, ...values);

    const svg = svgEl('svg', {
        viewBox: `0 0 ${width} ${height}`,
        width: '100%',
        height: '180',
        class: 'assistant-flow-chart',
    });

    // Ось X
    svg.appendChild(svgEl('line', {
        x1: padding.left,
        y1: padding.top + chartH,
        x2: padding.left + chartW,
        y2: padding.top + chartH,
        stroke: 'currentColor',
        'stroke-opacity': 0.3,
    }));

    const barGap = 6;
    const barW = (chartW - barGap * (depth - 1)) / depth;

    for (let i = 0; i < depth; i++) {
        const v = values[i] || 0;
        const h = (v / max) * chartH;
        const x = padding.left + i * (barW + barGap);
        const y = padding.top + chartH - h;

        svg.appendChild(svgEl('rect', {
            x,
            y,
            width: barW,
            height: h,
            fill: '#6c8cff',
            rx: 2,
        }));

        // Значение над столбцом
        if (v > 0) {
            const t = svgEl('text', {
                x: x + barW / 2,
                y: y - 4,
                'text-anchor': 'middle',
                'font-size': 10,
                fill: 'currentColor',
            });
            t.textContent = String(v);
            svg.appendChild(t);
        }

        // Подпись под столбцом
        const label = svgEl('text', {
            x: x + barW / 2,
            y: padding.top + chartH + 16,
            'text-anchor': 'middle',
            'font-size': 9,
            fill: 'currentColor',
        });
        label.textContent = labels[i] || `-${i}`;
        svg.appendChild(label);
    }

    container.appendChild(svg);
}

function renderTaskProgress(container: HTMLElement, done: number, open: number): void {
    const total = done + open;
    if (total === 0) {
        const p = container.createEl('p', { text: 'Задач нет.' });
        p.style.opacity = '0.7';
        return;
    }

    const percent = Math.round((done / total) * 100);
    const width = 400;
    const height = 28;

    const svg = svgEl('svg', {
        viewBox: `0 0 ${width} ${height}`,
        width: '100%',
        height: '28',
        class: 'assistant-flow-progress',
    });

    svg.appendChild(svgEl('rect', {
        x: 0, y: 0, width, height, rx: 6, fill: '#e0e0e0',
    }));
    svg.appendChild(svgEl('rect', {
        x: 0, y: 0, width: (percent / 100) * width, height, rx: 6, fill: '#4caf50',
    }));

    const t = svgEl('text', {
        x: width / 2, y: 19, 'text-anchor': 'middle',
        'font-size': 13, fill: '#000',
    });
    t.textContent = `${percent}% выполнено (${done}/${total})`;
    svg.appendChild(t);

    container.appendChild(svg);
}

function renderTagBars(container: HTMLElement, tags: [string, number][]): void {
    if (tags.length === 0) {
        const p = container.createEl('p', { text: 'Тегов нет.' });
        p.style.opacity = '0.7';
        return;
    }
    const max = Math.max(1, ...tags.map(([, c]) => c));
    const width = 400;
    const rowH = 22;
    const height = tags.length * rowH + 4;
    const labelW = 120;

    const svg = svgEl('svg', {
        viewBox: `0 0 ${width} ${height}`,
        width: '100%',
        height: String(height),
        class: 'assistant-flow-tags',
    });

    tags.forEach(([tag, count], i) => {
        const y = i * rowH;
        const barW = ((width - labelW - 30) * count) / max;

        const label = svgEl('text', {
            x: 0, y: y + 15, 'font-size': 11, fill: 'currentColor',
        });
        label.textContent = tag.length > 16 ? tag.slice(0, 15) + '…' : tag;
        svg.appendChild(label);

        svg.appendChild(svgEl('rect', {
            x: labelW, y: y + 4, width: Math.max(barW, 2), height: 14,
            rx: 2, fill: '#6c8cff',
        }));

        const cnt = svgEl('text', {
            x: labelW + Math.max(barW, 2) + 4, y: y + 15,
            'font-size': 11, fill: 'currentColor',
        });
        cnt.textContent = String(count);
        svg.appendChild(cnt);
    });

    container.appendChild(svg);
}

class ReportModal extends Modal {
    constructor(
        app: App,
        private report: string,
        private stats: Stats,
        private labels: string[],
        private onSave: () => Promise<void>
    ) {
        super(app);
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.addClass('assistant-flow-modal');
        contentEl.createEl('h2', { text: 'Отчёт Assistant Flow' });

        const actions = contentEl.createDiv({ cls: 'assistant-flow-actions' });
        actions.createEl('button', { text: 'Сохранить в файл' })
            .addEventListener('click', async () => { await this.onSave(); });
        actions.createEl('button', { text: 'Печать / PDF' })
            .addEventListener('click', () => window.print());
        actions.createEl('button', { text: 'Закрыть' })
            .addEventListener('click', () => this.close());

        const charts = contentEl.createDiv({ cls: 'assistant-flow-charts' });

        charts.createEl('h3', { text: 'Активность по неделям' });
        renderBarChart(charts, this.stats.byWeek, this.stats.depth, this.labels);

        charts.createEl('h3', { text: 'Прогресс по задачам' });
        renderTaskProgress(charts, this.stats.done, this.stats.open);

        charts.createEl('h3', { text: `Топ-${this.stats.sortedTags.length} тегов` });
        renderTagBars(charts, this.stats.sortedTags);

        contentEl.createEl('h3', { text: 'Текст отчёта' });
        const pre = contentEl.createEl('pre', { cls: 'assistant-flow-report' });
        pre.setText(this.report);
    }

    onClose() {
        this.contentEl.empty();
    }
}

export default class AssistantFlowPlugin extends Plugin {
    settings!: AssistantFlowSettings;

    async onload() {
        await this.loadSettings();
        console.log('Assistant Flow загружен');

        this.addRibbonIcon('search', 'Assistant Flow: анализ заметок', () => {
            this.countNotes();
        });

        this.addCommand({ id: 'count-notes', name: 'Посчитать заметки', callback: () => this.countNotes() });
        this.addCommand({ id: 'count-tasks', name: 'Посчитать задачи', callback: () => this.countTasks() });
        this.addCommand({ id: 'analyze-by-date', name: 'Анализ по датам', callback: () => this.analyzeByDate() });
        this.addCommand({ id: 'generate-report', name: 'Сгенерировать отчёт', callback: () => this.generateReport() });

        this.addSettingTab(new AssistantFlowSettingTab(this.app, this));
    }

    onunload() {
        console.log('Assistant Flow выгружен');
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    private getFiles(): TFile[] {
        const files = this.app.vault.getMarkdownFiles();
        const folder = this.settings.scanFolder.trim().replace(/^\/+|\/+$/g, '');
        if (!folder) return files;
        return files.filter(f => f.path.startsWith(folder + '/'));
    }

    async countNotes() {
        const files = this.getFiles();
        const total = files.length;

        const tagCounts: Record<string, number> = {};
        for (const file of files) {
            const cache = this.app.metadataCache.getFileCache(file);
            if (cache?.tags) {
                for (const tag of cache.tags) {
                    tagCounts[tag.tag] = (tagCounts[tag.tag] || 0) + 1;
                }
            }
        }

        const sortedTags = Object.entries(tagCounts)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5);

        let message = `Всего заметок: ${total}\n\nТоп-5 тегов:\n`;
        for (const [tag, count] of sortedTags) {
            message += `${tag}: ${count}\n`;
        }

        new Notice(message, 8000);
        console.log('Статистика:', { total, tagCounts });
    }

    async countTasks() {
        const files = this.getFiles();
        let done = 0;
        let open = 0;

        for (const file of files) {
            const content = await this.app.vault.read(file);
            const doneMatches = content.match(/- \[x\]/gi);
            const openMatches = content.match(/- \[ \]/g);
            done += doneMatches ? doneMatches.length : 0;
            open += openMatches ? openMatches.length : 0;
        }

        const message = `Задачи:\nВыполнено: ${done}\nОткрыто: ${open}\nВсего: ${done + open}`;
        new Notice(message, 8000);
        console.log('Задачи:', { done, open });
    }

    async analyzeByDate() {
        const files = this.getFiles();
        const now = Date.now();
        const dayMs = 24 * 60 * 60 * 1000;
        const depth = this.settings.weeksDepth;

        const byWeek: Record<number, number> = {};
        for (const file of files) {
            const ageMs = now - file.stat.mtime;
            const weekIndex = Math.floor(ageMs / (7 * dayMs));
            if (weekIndex < depth) {
                byWeek[weekIndex] = (byWeek[weekIndex] || 0) + 1;
            }
        }

        let message = 'Активность по неделям:\n';
        const labels = [
            'Эта неделя', 'Прошлая неделя', '2 недели назад', '3 недели назад',
            '4 недели назад', '5 недель назад', '6 недель назад', '7 недель назад',
        ];
        for (let i = 0; i < depth; i++) {
            message += `${labels[i] || `${i} недель назад`}: ${byWeek[i] || 0}\n`;
        }

        new Notice(message, 8000);
        console.log('По датам:', byWeek);
    }

    private async collectStats(files: TFile[]): Promise<Stats> {
        const total = files.length;
        const tagCounts: Record<string, number> = {};
        for (const file of files) {
            const cache = this.app.metadataCache.getFileCache(file);
            if (cache?.tags) {
                for (const tag of cache.tags) {
                    tagCounts[tag.tag] = (tagCounts[tag.tag] || 0) + 1;
                }
            }
        }

        const sortedTags = Object.entries(tagCounts)
            .sort((a, b) => b[1] - a[1])
            .slice(0, this.settings.topTags);

        let done = 0;
        let open = 0;
        for (const file of files) {
            const content = await this.app.vault.read(file);
            const doneMatches = content.match(/- \[x\]/gi);
            const openMatches = content.match(/- \[ \]/g);
            done += doneMatches ? doneMatches.length : 0;
            open += openMatches ? openMatches.length : 0;
        }

        const now = Date.now();
        const dayMs = 24 * 60 * 60 * 1000;
        const depth = this.settings.weeksDepth;
        const byWeek: Record<number, number> = {};
        for (const file of files) {
            const ageMs = now - file.stat.mtime;
            const weekIndex = Math.floor(ageMs / (7 * dayMs));
            if (weekIndex < depth) {
                byWeek[weekIndex] = (byWeek[weekIndex] || 0) + 1;
            }
        }

        return { total, tagCounts, sortedTags, done, open, byWeek, depth };
    }

        private buildReport(stats: Stats, labels: string[]): string {
        const { total, tagCounts, sortedTags, done, open, byWeek, depth } = stats;
        const date = new Date().toLocaleDateString('ru-RU');

        let report = `# Отчёт Assistant Flow\n\n`;
        report += `Дата: ${date}\n\n`;

        report += `## Общая статистика\n`;
        report += `- Всего заметок: ${total}\n`;
        report += `- Уникальных тегов: ${Object.keys(tagCounts).length}\n`;
        report += `- Задач выполнено: ${done}\n`;
        report += `- Задач открыто: ${open}\n\n`;

        report += `## Топ-${this.settings.topTags} тегов\n`;
        for (const [tag, count] of sortedTags) {
            report += `- ${tag}: ${count}\n`;
        }
        report += `\n`;

        report += `## Активность по неделям\n`;
        for (let i = 0; i < depth; i++) {
            report += `- ${labels[i] || `${i} недель назад`}: ${byWeek[i] || 0}\n`;
        }
        report += `\n`;

        if (this.settings.includeInsights) {
            report += `## Инсайты\n`;

            const topTag = sortedTags[0];
            if (topTag) {
                report += `- Самая частая тема: ${topTag[0]} (${topTag[1]} заметок).\n`;
            }

            if (done + open > 0) {
                const percent = Math.round((done / (done + open)) * 100);
                report += `- Прогресс по задачам: ${percent}% выполнено.\n`;
            }

            if (byWeek[0] !== undefined || byWeek[1] !== undefined) {
                const diff = (byWeek[0] || 0) - (byWeek[1] || 0);
                if (diff > 0) {
                    report += `- Активность выросла на ${diff} заметок по сравнению с прошлой неделей.\n`;
                } else if (diff < 0) {
                    report += `- Активность снизилась на ${Math.abs(diff)} заметок по сравнению с прошлой неделей.\n`;
                } else {
                    report += `- Активность на том же уровне, что и на прошлой неделе.\n`;
                }
            }

            const activeWeeks = Object.values(byWeek).filter(v => v > 0).length;
            if (activeWeeks >= 3) {
                report += `- Вы ведёте заметки регулярно (активность в ${activeWeeks} из ${depth} недель).\n`;
            } else if (activeWeeks === 1) {
                report += `- Заметки ведутся нерегулярно (активность только в 1 неделе из ${depth}). Попробуйте писать чаще.\n`;
            }
        }

        return report;
    }

    async generateReport() {
        const files = this.getFiles();
        const stats = await this.collectStats(files);
        const labels = [
            'Эта неделя', 'Прошлая неделя', '2 недели назад', '3 недели назад',
            '4 недели назад', '5 недель назад', '6 недель назад', '7 недель назад',
        ];
        const report = this.buildReport(stats, labels);

        new ReportModal(this.app, report, stats, labels, async () => {
            await this.saveReportFile(report);
        }).open();

        console.log('Отчёт сгенерирован');
    }

    private async saveReportFile(report: string) {
        const date = new Date().toLocaleDateString('ru-RU').replace(/\./g, '-');
        const baseName = `Assistant Flow Report ${date}.md`;
        const folder = this.settings.reportFolder.trim().replace(/^\/+|\/+$/g, '');
        const fileName = folder ? `${folder}/${baseName}` : baseName;

        const existing = this.app.vault.getAbstractFileByPath(fileName);
        if (existing) {
            await this.app.vault.modify(existing as TFile, report);
            new Notice(`Отчёт обновлён: ${fileName}`, 8000);
        } else {
            if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
                await this.app.vault.createFolder(folder);
            }
            await this.app.vault.create(fileName, report);
            new Notice(`Отчёт создан: ${fileName}`, 8000);
        }
    }
}

class AssistantFlowSettingTab extends PluginSettingTab {
    constructor(app: App, private plugin: AssistantFlowPlugin) {
        super(app, plugin);
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();

        new Setting(containerEl)
            .setName('Папка для сканирования')
            .setDesc('Путь от корня хранилища. Пусто — всё хранилище.')
            .addText(text => text
                .setPlaceholder('Например: Учёба')
                .setValue(this.plugin.settings.scanFolder)
                .onChange(async (value) => {
                    this.plugin.settings.scanFolder = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Глубина анализа (недель)')
            .setDesc('Сколько последних недель учитывать в анализе активности.')
            .addSlider(slider => slider
                .setLimits(1, 8, 1)
                .setValue(this.plugin.settings.weeksDepth)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.weeksDepth = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Топ-N тегов в отчёте')
            .setDesc('Сколько самых частых тегов показывать.')
            .addSlider(slider => slider
                .setLimits(3, 20, 1)
                .setValue(this.plugin.settings.topTags)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.topTags = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Папка для отчёта')
            .setDesc('Куда сохранять отчёт. Пусто — корень хранилища.')
            .addText(text => text
                .setPlaceholder('Например: Отчёты')
                .setValue(this.plugin.settings.reportFolder)
                .onChange(async (value) => {
                    this.plugin.settings.reportFolder = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Включать инсайты')
            .setDesc('Добавлять блок «Инсайты» в отчёт.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.includeInsights)
                .onChange(async (value) => {
                    this.plugin.settings.includeInsights = value;
                    await this.plugin.saveSettings();
                }));
    }
}