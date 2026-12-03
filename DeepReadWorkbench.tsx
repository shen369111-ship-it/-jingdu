'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  BookOpen, Sparkles, MessageSquare, FileText, Download, Sun, Moon, Coffee,
  Send, BookmarkPlus, Lightbulb, CheckSquare, AlertTriangle, Quote, Loader2, ArrowLeft
} from 'lucide-react';
import { BookMetadata, DeepReadGuide, StructuredDeepRead, UserNoteHighlight, UserProfile } from '@/types/database';
import { createClient } from '@/lib/supabase/client';
import CheckoutPanel from '@/components/billing/CheckoutPanel';

type ReaderTheme = 'sepia' | 'light' | 'dark';

interface Props {
  book: BookMetadata;
  profile: UserProfile | null;
  initialGuide: DeepReadGuide | null;
  initialNotes: UserNoteHighlight[];
  initialProgress: number;
}

export default function DeepReadWorkbench({
  book,
  profile,
  initialGuide,
  initialNotes,
  initialProgress,
}: Props) {
  const router = useRouter();
  const supabase = createClient();

  const [theme, setTheme] = useState<ReaderTheme>('sepia');
  const [fontSize, setFontSize] = useState<number>(16);
  const [progress, setProgress] = useState<number>(initialProgress);
  const [mobileTab, setMobileTab] = useState<'outline' | 'reader' | 'ai'>('reader');

  const [guideData, setGuideData] = useState<StructuredDeepRead | null>(initialGuide?.structured_content || null);
  const [streamingRawText, setStreamingRawText] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState<boolean>(false);

  const [selectedText, setSelectedText] = useState<string>('');
  const [selectionPos, setSelectionPos] = useState<{ x: number; y: number } | null>(null);
  const readerRef = useRef<HTMLDivElement>(null);

  const [rightTab, setRightTab] = useState<'chat' | 'notes'>('chat');
  const [chatMessages, setChatMessages] = useState<{ role: 'user' | 'assistant'; content: string }[]>([
    {
      role: 'assistant',
      content: `你好！我是《${book.title}》的专属精读导师。你可以随时向我提问书中的核心概念，或在左侧划选任意段落让我为你深度剖析。`,
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [isChatStreaming, setIsChatStreaming] = useState(false);

  const [notes, setNotes] = useState<UserNoteHighlight[]>(initialNotes);
  const [scratchpad, setScratchpad] = useState('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  useEffect(() => {
    if (!guideData && !isGenerating) {
      triggerDeepReadGeneration();
    }
  }, []);

  const triggerDeepReadGeneration = async () => {
    setIsGenerating(true);
    setStreamingRawText('');
    try {
      const res = await fetch('/api/ai/deep-read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId: book.id, targetLang: profile?.preferred_language || 'zh-CN' }),
      });

      if (res.status === 401) {
        router.push(`/auth/login?redirect=/read/${book.id}`);
        return;
      }
      if (res.status === 402) {
        setUpgradeModalOpen(true);
        setIsGenerating(false);
        return;
      }

      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const json = await res.json();
        if (json.guide?.structured_content) setGuideData(json.guide.structured_content);
        setIsGenerating(false);
        return;
      }

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let accumulated = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setStreamingRawText(accumulated);
      }

      const cleaned = accumulated.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      setGuideData(JSON.parse(cleaned));
    } catch {
      // 保持静默处理，防止崩溃
    } finally {
      setIsGenerating(false);
    }
  };

  const handleMouseUp = () => {
    const selection = window.getSelection();
    const text = selection?.toString().trim();
    if (text && text.length > 5 && readerRef.current?.contains(selection?.anchorNode || null)) {
      const range = selection!.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      setSelectedText(text);
      setSelectionPos({ x: rect.left + rect.width / 2, y: rect.top - 12 });
    } else {
      setSelectionPos(null);
    }
  };

  const handleSaveHighlight = async () => {
    if (!selectedText || !profile) return;
    setSelectionPos(null);
    const { data, error } = await supabase
      .from('user_notes_highlights')
      .insert({
        user_id: profile.id,
        book_id: book.id,
        highlighted_text: selectedText,
        user_reflection: '',
      })
      .select()
      .single();

    if (!error && data) {
      setNotes((prev) => [data, ...prev]);
      setRightTab('notes');
      setMobileTab('ai');
    }
  };

  const handleExplainSelection = async () => {
    if (!selectedText) return;
    const targetQuote = selectedText;
    setSelectionPos(null);
    setRightTab('chat');
    setMobileTab('ai');
    setChatMessages((prev) => [...prev, { role: 'user', content: `请深度解析这段内容：\n“${targetQuote}”` }]);
    await streamSocraticResponse('explain_selection', targetQuote, []);
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || isChatStreaming) return;
    const userMsg = { role: 'user' as const, content: chatInput.trim() };
    const nextHistory = [...chatMessages, userMsg];
    setChatMessages(nextHistory);
    setChatInput('');
    await streamSocraticResponse('chat', '', nextHistory);
  };

  const streamSocraticResponse = async (
    mode: 'chat' | 'explain_selection',
    quote: string,
    history: { role: 'user' | 'assistant'; content: string }[]
  ) => {
    setIsChatStreaming(true);
    setChatMessages((prev) => [...prev, { role: 'assistant', content: '' }]);

    try {
      const res = await fetch('/api/ai/socratic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookTitle: book.title,
          authors: book.authors?.join(', '),
          selectedText: quote,
          messages: history,
          mode,
        }),
      });

      if (res.status === 402) {
        setUpgradeModalOpen(true);
        setIsChatStreaming(false);
        return;
      }

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let reply = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        reply += decoder.decode(value, { stream: true });
        setChatMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = { role: 'assistant', content: reply };
          return updated;
        });
      }
    } finally {
      setIsChatStreaming(false);
    }
  };

  useEffect(() => {
    if (!scratchpad.trim() || !profile) return;
    setSaveStatus('saving');
    const timer = setTimeout(async () => {
      const { data } = await supabase
        .from('user_notes_highlights')
        .insert({
          user_id: profile.id,
          book_id: book.id,
          user_reflection: scratchpad.trim(),
        })
        .select()
        .single();

      if (data) {
        setNotes((prev) => [data, ...prev]);
        setScratchpad('');
      }
      setSaveStatus('saved');
    }, 1500);
    return () => clearTimeout(timer);
  }, [scratchpad, profile, book.id, supabase]);

  const handleExportMarkdown = () => {
    if (!guideData) return;
    const mdLines = [
      `# 《${book.title}》深度精读报告`,
      `**作者**：${book.authors?.join(', ')}`,
      `\n## 一句话核心论点\n> ${guideData.one_sentence_thesis}`,
      `\n## 核心思维模型\n${guideData.mental_models.map((m) => `- **${m.name}**：${m.explanation}（应用：${m.application}）`).join('\n')}`,
      `\n## 逐章深度拆解\n${guideData.chapter_breakdown.map((c) => `### ${c.chapter}\n${c.summary}\n${c.key_takeaways.map((k) => `- ${k}`).join('\n')}`).join('\n\n')}`,
      `\n## 落地行动清单\n${guideData.actionable_checklist.map((a) => `- [ ] **${a.step}**：${a.context}`).join('\n')}`,
      `\n## 我的云端划重点与费曼笔记\n${notes.map((n) => `> ${n.highlighted_text || ''}\n- **思考**：${n.user_reflection || '无'}`).join('\n\n')}`,
    ].join('\n');

    const blob = new Blob([mdLines], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${book.title}-精读内化笔记.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleProgressChange = async (val: number) => {
    setProgress(val);
    if (!profile) return;
    await supabase
      .from('user_library')
      .update({
        progress_percent: val,
        status: val === 100 ? 'completed' : 'reading',
        last_read_at: new Date().toISOString(),
      })
      .eq('user_id', profile.id)
      .eq('book_id', book.id);
  };

  const themeClasses: Record<ReaderTheme, string> = {
    sepia: 'bg-[#F8F4EC] text-[#2C2825] border-[#E6DEC8]',
    light: 'bg-white text-zinc-900 border-zinc-200',
    dark: 'bg-[#141416] text-zinc-200 border-zinc-800',
  };

  return (
    <div className={`flex h-screen flex-col overflow-hidden ${themeClasses[theme]}`}>
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-inherit px-4">
        <div className="flex items-center gap-3">
          <button
            onClick={() => router.push('/dashboard')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium opacity-80 hover:opacity-100"
          >
            <ArrowLeft className="h-4 w-4" /> 返回书房
          </button>
          <span className="hidden text-sm font-semibold sm:inline">《{book.title}》</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-inherit p-0.5 text-xs">
            <button onClick={() => setFontSize((s) => Math.max(14, s - 1))} className="px-2 py-1">A-</button>
            <span className="px-1.5 opacity-60">{fontSize}px</span>
            <button onClick={() => setFontSize((s) => Math.min(22, s + 1))} className="px-2 py-1">A+</button>
          </div>

          <div className="flex items-center rounded-lg border border-inherit p-0.5">
            <button onClick={() => setTheme('sepia')} className={`rounded p-1.5 ${theme === 'sepia' ? 'bg-amber-900/10' : ''}`}>
              <Coffee className="h-3.5 w-3.5" />
            </button>
            <button onClick={() => setTheme('light')} className={`rounded p-1.5 ${theme === 'light' ? 'bg-zinc-200' : ''}`}>
              <Sun className="h-3.5 w-3.5" />
            </button>
            <button onClick={() => setTheme('dark')} className={`rounded p-1.5 ${theme === 'dark' ? 'bg-zinc-700' : ''}`}>
              <Moon className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            onClick={handleExportMarkdown}
            className="hidden items-center gap-1.5 rounded-lg border border-inherit px-3 py-1.5 text-xs font-medium sm:inline-flex"
          >
            <Download className="h-3.5 w-3.5" /> 导出 MD
          </button>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        <aside className={`${mobileTab === 'outline' ? 'flex w-full' : 'hidden'} flex-col justify-between border-r border-inherit p-5 lg:flex lg:w-72 lg:shrink-0`}>
          <div className="overflow-y-auto">
            {book.cover_url && <img src={book.cover_url} alt={book.title} className="mb-4 h-36 w-auto rounded-lg shadow-sm" />}
            <h2 className="text-base font-bold leading-snug">{book.title}</h2>
            <p className="mt-1 text-xs opacity-70">{book.authors?.join(', ')}</p>

            <nav className="mt-6 space-y-2 text-xs font-medium">
              <a href="#thesis" onClick={() => setMobileTab('reader')} className="block rounded-lg px-2.5 py-2 hover:bg-black/5">01. 核心论点与背景</a>
              <a href="#models" onClick={() => setMobileTab('reader')} className="block rounded-lg px-2.5 py-2 hover:bg-black/5">02. 核心思维模型</a>
              <a href="#chapters" onClick={() => setMobileTab('reader')} className="block rounded-lg px-2.5 py-2 hover:bg-black/5">03. 逐章深度拆解</a>
              <a href="#checklist" onClick={() => setMobileTab('reader')} className="block rounded-lg px-2.5 py-2 hover:bg-black/5">04. 可落地行动清单</a>
              <a href="#critical" onClick={() => setMobileTab('reader')} className="block rounded-lg px-2.5 py-2 hover:bg-black/5">05. 批判性思考与局限</a>
            </nav>
          </div>

          <div className="border-t border-inherit pt-4">
            <div className="flex justify-between text-xs">
              <span>内化进度</span>
              <span className="font-semibold">{progress}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={progress}
              onChange={(e) => handleProgressChange(Number(e.target.value))}
              className="mt-2 w-full accent-zinc-900"
            />
          </div>
        </aside>

        <main
          ref={readerRef}
          onMouseUp={handleMouseUp}
          style={{ fontSize: `${fontSize}px` }}
          className={`${mobileTab === 'reader' ? 'block' : 'hidden'} relative flex-1 overflow-y-auto px-5 py-8 leading-relaxed lg:block lg:px-12`}
        >
          {selectionPos && (
            <div
              style={{ top: Math.max(16, selectionPos.y - 44), left: Math.max(16, selectionPos.x - 120) }}
              className="fixed z-50 flex items-center gap-1 rounded-xl bg-zinc-900 p-1.5 text-xs text-white shadow-xl"
            >
              <button onClick={handleSaveHighlight} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 hover:bg-zinc-800">
                <BookmarkPlus className="h-3.5 w-3.5 text-amber-400" /> 存入笔记
              </button>
              <div className="h-4 w-[1px] bg-zinc-700" />
              <button onClick={handleExplainSelection} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 hover:bg-zinc-800">
                <Sparkles className="h-3.5 w-3.5 text-emerald-400" /> AI 深度解释
              </button>
            </div>
          )}

          <div className="mx-auto max-w-3xl space-y-10 pb-24">
            {isGenerating ? (
              <div className="rounded-2xl border border-inherit p-6">
                <div className="flex items-center gap-2.5 text-sm font-medium">
                  <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                  <span>AI 精读引擎正在深度拆解全书思想体系（流式生成中）...</span>
                </div>
                <pre className="mt-4 max-h-96 overflow-hidden whitespace-pre-wrap font-mono text-xs opacity-60">
                  {streamingRawText || '正在连接知识图谱...'}
                </pre>
              </div>
            ) : guideData ? (
              <>
                <section id="thesis" className="rounded-2xl border border-inherit bg-black/[0.02] p-6">
                  <span className="text-xs font-semibold uppercase tracking-wider text-amber-700">核心底层论点</span>
                  <p className="mt-2 text-xl font-bold leading-snug">{guideData.one_sentence_thesis}</p>
                  <p className="mt-4 text-sm opacity-80">{guideData.author_background}</p>
                </section>

                <section id="models" className="space-y-4">
                  <h3 className="flex items-center gap-2 text-lg font-bold">
                    <Lightbulb className="h-5 w-5 text-amber-600" /> 核心思维模型
                  </h3>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {guideData.mental_models.map((model, idx) => (
                      <div key={idx} className="rounded-xl border border-inherit p-4">
                        <h4 className="font-bold">{model.name}</h4>
                        <p className="mt-1.5 text-sm opacity-80">{model.explanation}</p>
                        <p className="mt-2.5 rounded-lg bg-black/[0.03] p-2.5 text-xs">
                          <strong>实战应用：</strong>{model.application}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>

                <section id="chapters" className="space-y-6">
                  <h3 className="flex items-center gap-2 text-lg font-bold">
                    <BookOpen className="h-5 w-5 text-amber-600" /> 逐章逻辑深度拆解
                  </h3>
                  {guideData.chapter_breakdown.map((chap, idx) => (
                    <div key={idx} className="rounded-xl border border-inherit p-5">
                      <h4 className="text-base font-bold">{chap.chapter}</h4>
                      <p className="mt-2.5 opacity-90">{chap.summary}</p>
                      <ul className="mt-4 space-y-1.5 border-t border-inherit pt-3 text-sm">
                        {chap.key_takeaways.map((point, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-600" />
                            <span>{point}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>

                <section id="checklist" className="space-y-3">
                  <h3 className="flex items-center gap-2 text-lg font-bold">
                    <CheckSquare className="h-5 w-5 text-emerald-600" /> 知识内化行动清单
                  </h3>
                  {guideData.actionable_checklist.map((item, idx) => (
                    <div key={idx} className="flex items-start gap-3 rounded-xl border border-inherit p-4">
                      <input type="checkbox" className="mt-1 h-4 w-4 rounded accent-zinc-900" />
                      <div>
                        <p className="font-semibold text-sm">{item.step}</p>
                        <p className="mt-1 text-xs opacity-75">{item.context}</p>
                      </div>
                    </div>
                  ))}
                </section>

                <section id="critical" className="space-y-4">
                  <h3 className="flex items-center gap-2 text-lg font-bold">
                    <AlertTriangle className="h-5 w-5 text-rose-600" /> 批判性思考与局限性
                  </h3>
                  <div className="space-y-3 rounded-xl border border-inherit p-5 text-sm">
                    <p><strong>理论贡献：</strong>{guideData.critical_analysis.strengths}</p>
                    <p><strong>边界与局限：</strong>{guideData.critical_analysis.limitations}</p>
                    <p><strong>反方观点：</strong>{guideData.critical_analysis.counter_arguments}</p>
                  </div>
                  <div className="space-y-2.5 pt-2">
                    {guideData.golden_quotes?.map((quote, idx) => (
                      <blockquote key={idx} className="flex gap-3 rounded-xl bg-black/[0.03] p-4 text-sm italic">
                        <Quote className="h-4 w-4 shrink-0 opacity-50" />
                        <span>{quote}</span>
                      </blockquote>
                    ))}
                  </div>
                </section>
              </>
            ) : null}
          </div>
        </main>

        <aside className={`${mobileTab === 'ai' ? 'flex w-full' : 'hidden'} flex-col border-l border-inherit lg:flex lg:w-96 lg:shrink-0`}>
          <div className="flex border-b border-inherit">
            <button
              onClick={() => setRightTab('chat')}
              className={`flex flex-1 items-center justify-center gap-1.5 py-3 text-xs font-semibold ${
                rightTab === 'chat' ? 'border-b-2 border-zinc-900' : 'opacity-60'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" /> AI 书童追问
            </button>
            <button
              onClick={() => setRightTab('notes')}
              className={`flex flex-1 items-center justify-center gap-1.5 py-3 text-xs font-semibold ${
                rightTab === 'notes' ? 'border-b-2 border-zinc-900' : 'opacity-60'
              }`}
            >
              <FileText className="h-3.5 w-3.5" /> 云端笔记 ({notes.length})
            </button>
          </div>

          {rightTab === 'chat' ? (
            <>
              <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">
                {chatMessages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`rounded-2xl p-3.5 leading-relaxed ${
                      m.role === 'user' ? 'ml-8 bg-zinc-900 text-white' : 'mr-4 border border-inherit bg-black/[0.02]'
                    }`}
                  >
                    {m.content}
                  </div>
                ))}
              </div>
              <form onSubmit={handleSendChat} className="border-t border-inherit p-3">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="向这本书提问，或检验你的理解..."
                    className="h-10 flex-1 rounded-xl border border-inherit bg-transparent px-3 text-xs focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isChatStreaming}
                    className="flex h-10 w-10 items-center justify-center rounded-xl bg-zinc-900 text-white disabled:opacity-50"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="flex flex-1 flex-col overflow-hidden p-4">
              <div className="mb-3">
                <div className="mb-1 flex justify-between text-[11px] opacity-60">
                  <span>费曼输出随手记（1.5s 自动上云）</span>
                  <span>{saveStatus === 'saving' ? '同步中...' : saveStatus === 'saved' ? '已保存' : ''}</span>
                </div>
                <textarea
                  rows={3}
                  value={scratchpad}
                  onChange={(e) => setScratchpad(e.target.value)}
                  placeholder="用你自己的话复述这本书带给你的最大启发..."
                  className="w-full rounded-xl border border-inherit bg-transparent p-3 text-xs focus:outline-none"
                />
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto">
                {notes.map((note) => (
                  <div key={note.id} className="rounded-xl border border-inherit p-3 text-xs">
                    {note.highlighted_text && (
                      <blockquote className="border-l-2 border-amber-600 pl-2.5 italic opacity-80">
                        “{note.highlighted_text}”
                      </blockquote>
                    )}
                    {note.user_reflection && <p className="mt-2 font-medium">{note.user_reflection}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>

      <nav className="flex h-14 shrink-0 items-center justify-around border-t border-inherit lg:hidden">
        <button onClick={() => setMobileTab('outline')} className={`flex flex-col items-center text-[11px] ${mobileTab === 'outline' ? 'font-bold' : 'opacity-60'}`}>
          <BookOpen className="h-4 w-4" /> 大纲
        </button>
        <button onClick={() => setMobileTab('reader')} className={`flex flex-col items-center text-[11px] ${mobileTab === 'reader' ? 'font-bold' : 'opacity-60'}`}>
          <FileText className="h-4 w-4" /> 精读
        </button>
        <button onClick={() => setMobileTab('ai')} className={`flex flex-col items-center text-[11px] ${mobileTab === 'ai' ? 'font-bold' : 'opacity-60'}`}>
          <Sparkles className="h-4 w-4" /> AI 书童/笔记
        </button>
      </nav>

      {upgradeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="relative w-full max-w-md">
            <button
              onClick={() => setUpgradeModalOpen(false)}
              className="absolute top-4 right-4 z-10 rounded-lg bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-700"
            >
              关闭
            </button>
            <CheckoutPanel />
          </div>
        </div>
      )}
    </div>
  );
}
