import { useEffect, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronDown,
  CircleHelp,
  Copy,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react'
import { Button, Dialog, EmptyState, IconButton, Menu, Popover, SearchInput, Tabs, ToolbarButton } from './index'
import './tokens.css'
import './preview.css'

type Theme = 'dark' | 'light'
type PreviewState = 'default' | 'hover' | 'active' | 'focus-visible' | 'disabled' | 'loading'

const PREVIEW_STATES: readonly PreviewState[] = [
  'default',
  'hover',
  'active',
  'focus-visible',
  'disabled',
  'loading',
]

const STATE_LABELS: Record<PreviewState, string> = {
  default: 'افتراضي',
  hover: 'تمرير',
  active: 'نشط',
  'focus-visible': 'تركيز',
  disabled: 'معطّل',
  loading: 'جارٍ التحميل',
}

function StateSample({ state, children }: { state: PreviewState; children: ReactNode }) {
  return (
    <div className={`ui-state-sample ui-preview-state-${state}`}>
      <span className="ui-state-label">{STATE_LABELS[state]}</span>
      {children}
    </div>
  )
}

function ButtonStates() {
  return (
    <section className="ui-preview-section" aria-labelledby="ui-button-states">
      <h2 id="ui-button-states">الأزرار</h2>
      <div className="ui-state-grid">
        {PREVIEW_STATES.map((state) => (
          <StateSample key={state} state={state}>
            <Button
              variant="primary"
              disabled={state === 'disabled'}
              loading={state === 'loading'}
            >
              {state !== 'loading' && <Check size={16} strokeWidth={1.75} aria-hidden="true" />}
              تطبيق
            </Button>
          </StateSample>
        ))}
      </div>
      <div className="ui-variant-row" aria-label="أنواع الأزرار">
        <Button variant="primary">أساسي</Button>
        <Button variant="secondary">ثانوي</Button>
        <Button variant="ghost">هادئ</Button>
      </div>
    </section>
  )
}

function IconButtonStates() {
  return (
    <section className="ui-preview-section" aria-labelledby="ui-icon-button-states">
      <h2 id="ui-icon-button-states">أزرار الأيقونات</h2>
      <div className="ui-state-grid">
        {PREVIEW_STATES.map((state) => (
          <StateSample key={state} state={state}>
            <IconButton
              icon={state === 'loading' ? Settings : Copy}
              label="نسخ المحتوى"
              active={state === 'active'}
              disabled={state === 'disabled'}
              loading={state === 'loading'}
            />
          </StateSample>
        ))}
      </div>
    </section>
  )
}

function ToolbarButtonStates() {
  return (
    <section className="ui-preview-section" aria-labelledby="ui-toolbar-states">
      <h2 id="ui-toolbar-states">أزرار شريط الأدوات</h2>
      <div className="ui-state-grid">
        {PREVIEW_STATES.map((state) => (
          <StateSample key={state} state={state}>
            <ToolbarButton
              icon={Search}
              label="بحث"
              count={state === 'active' ? 2 : undefined}
              active={state === 'active'}
              disabled={state === 'disabled'}
              loading={state === 'loading'}
            />
          </StateSample>
        ))}
      </div>
    </section>
  )
}

function SearchInputStates() {
  return (
    <section className="ui-preview-section" aria-labelledby="ui-search-states">
      <h2 id="ui-search-states">حقل البحث</h2>
      <div className="ui-state-grid">
        {PREVIEW_STATES.map((state) => (
          <StateSample key={state} state={state}>
            <SearchInput
              label="بحث في المكونات"
              placeholder="بحث..."
              disabled={state === 'disabled'}
              loading={state === 'loading'}
            />
          </StateSample>
        ))}
      </div>
    </section>
  )
}

function CompositeComponents() {
  return (
    <section className="ui-preview-section" aria-labelledby="ui-composites">
      <h2 id="ui-composites">المكونات المركّبة</h2>
      <div className="ui-composite-grid">
        <article className="ui-component-card">
          <h3>Popover</h3>
          <Popover
            trigger={<Button variant="secondary">فتح القائمة</Button>}
          >
            <div className="ui-popover-demo">
              <strong>محتوى القائمة</strong>
              <p>مساحة هادئة للمحتوى والإجراءات.</p>
              <Button variant="ghost">تم</Button>
            </div>
          </Popover>
        </article>

        <article className="ui-component-card">
          <h3>Menu</h3>
          <Menu
            trigger={<Button variant="secondary">خيارات <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" /></Button>}
            items={[
              { label: 'إجراء أول' },
              { label: 'إجراء ثانٍ' },
              { label: 'إجراء غير متاح', disabled: true },
            ]}
          />
        </article>

        <article className="ui-component-card">
          <h3>Dialog</h3>
          <Dialog
            trigger={<Button variant="secondary">فتح نافذة</Button>}
            title="نافذة حوار"
            description="نمط حوار يمكن استخدامه لتأكيد إجراء أو عرض تفاصيل."
          >
            <Button variant="primary">متابعة</Button>
          </Dialog>
        </article>

        <article className="ui-component-card">
          <h3>Tabs</h3>
          <Tabs items={[
            { value: 'first', label: 'الأول', content: <p className="ui-tab-copy">محتوى القسم الأول.</p> },
            { value: 'second', label: 'الثاني', content: <p className="ui-tab-copy">محتوى القسم الثاني.</p> },
          ]} />
        </article>

        <article className="ui-component-card ui-empty-card">
          <h3>EmptyState</h3>
          <EmptyState
            icon={CircleHelp}
            title="لا يوجد محتوى بعد"
            description="ستظهر العناصر هنا عند توفرها."
            action={<Button variant="secondary"><Plus size={16} strokeWidth={1.75} aria-hidden="true" />إجراء</Button>}
          />
        </article>

        <article className="ui-component-card">
          <h3>حالة البحث الفارغة</h3>
          <SearchInput label="بحث تجريبي" placeholder="اكتب للبحث..." />
          <div className="ui-inline-actions">
            <IconButton icon={X} label="مسح البحث" />
            <Button variant="ghost">إلغاء</Button>
          </div>
        </article>
      </div>
    </section>
  )
}

export function UiPreview() {
  const [theme, setTheme] = useState<Theme>('dark')
  const isDark = theme === 'dark'

  useEffect(() => {
    document.documentElement.dataset.uiTheme = theme
    return () => {
      delete document.documentElement.dataset.uiTheme
    }
  }, [theme])

  return (
    <main className="ui-preview" data-theme={theme} dir="rtl">
      <div className="ui-preview-page">
        <header className="ui-preview-header">
          <div>
            <p className="ui-preview-eyebrow">نظام التصميم</p>
            <h1>مكتبة مكونات الواجهة</h1>
          </div>
          <div className="ui-theme-actions">
            <span>{isDark ? 'داكن' : 'فاتح'}</span>
            <IconButton
              icon={isDark ? Sun : Moon}
              label={isDark ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
              onClick={() => setTheme(isDark ? 'light' : 'dark')}
            />
          </div>
        </header>

        <ButtonStates />
        <IconButtonStates />
        <ToolbarButtonStates />
        <SearchInputStates />
        <CompositeComponents />

        <footer className="ui-preview-footer">
          الألوان والخط والمسافات مستمدة من رموز التصميم المشتركة.
        </footer>
      </div>
    </main>
  )
}
