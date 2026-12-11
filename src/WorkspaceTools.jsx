import { useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'

const systemTitles = {
  budget: 'Budget Tracker',
  calendar: 'Calendar',
  notepad: 'Notepad',
  flashcards: 'Flashcards',
}

const tables = {
  budget: 'budget_entries',
  calendar: 'calendar_events',
  notepad: 'notes',
  flashcards: 'flashcards',
}

const PRIMARY_CURRENCY = 'MMK'

const defaultBudgetCategories = [
  ...[
    ['Food & Dining', ['Groceries', 'Restaurants', 'Fast Food', 'Coffee & Tea', 'Snacks', 'Street Food', 'Food Delivery', 'Office Meals', 'Cooking Ingredients']],
    ['Transportation', ['Bus', 'Train', 'Taxi', 'Ride-hailing', 'Fuel / Petrol', 'Parking Fees', 'Vehicle Maintenance', 'Car Rental', 'Motorcycle Maintenance', 'Tolls']],
    ['Housing & Utilities', ['Rent', 'Electricity', 'Water', 'Internet', 'Phone Bills', 'Gas', 'Home Repairs', 'Furniture', 'Household Supplies', 'Cleaning Services']],
    ['Shopping', ['Clothing', 'Shoes', 'Accessories', 'Electronics', 'Computer Equipment', 'Mobile Accessories', 'Online Shopping', 'Personal Items', 'Gifts']],
    ['Healthcare', ['Doctor Visits', 'Medicine', 'Hospital', 'Dental Care', 'Eye Care', 'Health Insurance', 'Medical Tests', 'Personal Care', 'Fitness & Wellness']],
    ['Education', ['Tuition Fees', 'Online Courses', 'Books', 'School Supplies', 'Examination Fees', 'Language Learning', 'Programming Courses', 'Certifications']],
    ['Entertainment', ['Movies', 'Gaming', 'Concerts', 'Events', 'Streaming Services', 'Music', 'Hobbies', 'Social Activities']],
    ['Travel', ['Flights', 'Hotels', 'Accommodation', 'Travel Food', 'Travel Transportation', 'Travel Insurance', 'Tour Packages', 'Travel Shopping']],
    ['Financial Obligations', ['Loan Payments', 'Credit Card Payments', 'Interest Payments', 'Bank Fees', 'Insurance', 'Taxes', 'Family Support', 'Donations']],
    ['Personal Care', ['Haircuts', 'Skincare', 'Cosmetics', 'Hygiene Products', 'Laundry', 'Gym Membership', 'Beauty Services']],
    ['Technology & Subscriptions', ['Software', 'Cloud Storage', 'AI Subscriptions', 'Mobile Applications', 'Domain & Hosting', 'Internet Services', 'Gaming Subscriptions', 'Device Repairs']],
    ['Other Expenses', ['Unexpected Expenses', 'Emergency Expenses', 'Miscellaneous', 'Unclassified Transactions', 'Other']],
  ].flatMap(([name, subcategories]) => [
    { kind: 'expense', name, parent_name: '', color: '#6486b2' },
    ...subcategories.map((subcategory) => ({ kind: 'expense', name: subcategory, parent_name: name, color: '#6486b2' })),
  ]),
  ...['Salary', 'Freelance Income', 'Business Income', 'Part-time Job', 'Bonuses', 'Commissions', 'Investment Returns', 'Interest Income', 'Gifts Received', 'Refunds', 'Allowances', 'Rental Income', 'Other Income']
    .map((name) => ({ kind: 'income', name, parent_name: '', color: '#4ea487' })),
]

function localDateString(date) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return localDate.toISOString().slice(0, 10)
}

function previousPeriodRange(period, start, end) {
  const startDate = new Date(`${start}T00:00:00`)
  if (!Number.isFinite(startDate.getTime())) return null

  if (period === 'month' || period === 'last_month') {
    const previousStart = new Date(startDate.getFullYear(), startDate.getMonth() - 1, 1)
    const previousEnd = new Date(startDate.getFullYear(), startDate.getMonth(), 0)
    return [localDateString(previousStart), localDateString(previousEnd)]
  }
  if (period === 'year') {
    return [`${startDate.getFullYear() - 1}-01-01`, `${startDate.getFullYear() - 1}-12-31`]
  }

  const endDate = new Date(`${end}T00:00:00`)
  if (!Number.isFinite(endDate.getTime())) return null
  const periodDays = period === 'today' ? 1 : period === 'week' ? 7 : Math.round((endDate - startDate) / 86400000) + 1
  const previousEnd = new Date(startDate)
  previousEnd.setDate(previousEnd.getDate() - 1)
  const previousStart = new Date(previousEnd)
  previousStart.setDate(previousStart.getDate() - periodDays + 1)
  return [localDateString(previousStart), localDateString(previousEnd)]
}

function currency(amount, code = PRIMARY_CURRENCY) {
  return Number(amount).toLocaleString(undefined, { style: 'currency', currency: code })
}

function csvCell(value) {
  const text = String(value ?? '')
  const safeText = /^\s*[=+\-@]/.test(text) ? `'${text}` : text
  return `"${safeText.replaceAll('"', '""')}"`
}

function WorkspaceTools({ system, userId }) {
  const [records, setRecords] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(localDateString(new Date()))
  const [showAnswer, setShowAnswer] = useState(false)
  const [cardIndex, setCardIndex] = useState(0)
  const [form, setForm] = useState({})
  const [budgetLimits, setBudgetLimits] = useState([])
  const [savingsGoals, setSavingsGoals] = useState([])
  const [recurringRules, setRecurringRules] = useState([])
  const [budgetEditingId, setBudgetEditingId] = useState(null)
  const [budgetSearch, setBudgetSearch] = useState('')
  const [reportPeriod, setReportPeriod] = useState('month')
  const [limitForm, setLimitForm] = useState({})
  const [goalForm, setGoalForm] = useState({})
  const [recurringForm, setRecurringForm] = useState({})
  const [budgetCategories, setBudgetCategories] = useState([])
  const [categoryForm, setCategoryForm] = useState({ kind: 'expense', parent_name: '' })
  const [dashboardCurrency, setDashboardCurrency] = useState(PRIMARY_CURRENCY)
  const [dashboardPeriod, setDashboardPeriod] = useState('month')
  const [dashboardFrom, setDashboardFrom] = useState('')
  const [dashboardTo, setDashboardTo] = useState('')
  const [transactionType, setTransactionType] = useState('all')
  const [transactionCategory, setTransactionCategory] = useState('all')
  const [transactionPaymentMethod, setTransactionPaymentMethod] = useState('all')
  const [transactionSort, setTransactionSort] = useState('newest')
  const [transactionPage, setTransactionPage] = useState(1)

  useEffect(() => {
    let active = true
    async function loadRecords() {
      setLoading(true)
      setError('')
      try {
        if (system === 'budget') {
          const recurringResult = await supabase.rpc('process_due_budget_recurring')
          if (recurringResult.error) {
            console.error('Could not process recurring budget transactions:', recurringResult.error)
            if (active) setError('Recurring transactions could not be processed. Run the latest supabase/schema.sql to enable them.')
          }
        }

        const { data, error: loadError } = await supabase
          .from(tables[system])
          .select('*')
          .order(system === 'calendar' ? 'event_date' : 'created_at', { ascending: false })

        if (!active) return
        if (loadError) {
          console.error(`Could not load ${system} records:`, loadError)
          setError(`Could not load ${systemTitles[system].toLowerCase()}. Check that the latest supabase/schema.sql has been applied.`)
        } else {
          setRecords(data || [])
        }

        if (system === 'budget') {
          const [categoriesResult, limitsResult, goalsResult, recurringResult] = await Promise.all([
            supabase.from('budget_categories').select('*').order('kind').order('parent_name').order('name'),
            supabase.from('budget_monthly_limits').select('*').order('month_start', { ascending: false }),
            supabase.from('budget_savings_goals').select('*').order('created_at', { ascending: false }),
            supabase.from('budget_recurring').select('*').order('next_due_on', { ascending: true }),
          ])
          if (!active) return
          const auxiliaryError = categoriesResult.error || limitsResult.error || goalsResult.error || recurringResult.error
          if (auxiliaryError) {
            console.error('Could not load budget plans:', auxiliaryError)
            setError('Could not load budget data. Run the latest supabase/schema.sql.')
          } else {
            const existing = categoriesResult.data || []
            const keys = new Set(existing.map((category) => `${category.kind}|${category.parent_name}|${category.name}`))
            const legacyCategories = [...new Map((data || []).map((entry) => [
              `${entry.kind}||${entry.category}`,
              { kind: entry.kind, name: entry.category, parent_name: '', user_id: userId, is_default: false },
            ])).values()]
            const missingDefaults = defaultBudgetCategories
              .filter((category) => !keys.has(`${category.kind}|${category.parent_name}|${category.name}`))
              .map((category) => ({ ...category, user_id: userId, is_default: true }))
            const missingLegacy = legacyCategories.filter((category) => !keys.has(`${category.kind}|${category.parent_name}|${category.name}`))
            const categoriesToCreate = [...missingDefaults, ...missingLegacy]
            if (categoriesToCreate.length) {
              const { error: seedError } = await supabase
                .from('budget_categories')
                .upsert(categoriesToCreate, {
                  onConflict: 'user_id,kind,parent_name,name',
                  ignoreDuplicates: true,
                })
              if (seedError) {
                console.error('Could not initialize budget categories:', seedError)
                setError('Could not initialize your categories. Check the latest supabase/schema.sql and try again.')
              }
            }
            const { data: refreshedCategories, error: refreshError } = await supabase
              .from('budget_categories')
              .select('*')
              .order('kind')
              .order('parent_name')
              .order('name')
            if (refreshError) {
              console.error('Could not refresh budget categories:', refreshError)
              setError('Could not load budget categories. Please try again.')
            } else {
              setBudgetCategories(refreshedCategories || [])
            }
            setBudgetLimits(limitsResult.data || [])
            setSavingsGoals(goalsResult.data || [])
            setRecurringRules(recurringResult.data || [])
          }
        }
      } catch (loadError) {
        if (!active) return
        console.error(`Could not load ${system} records:`, loadError)
        setError(`Could not load ${systemTitles[system].toLowerCase()}. Check your connection and try again.`)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadRecords()
    return () => { active = false }
  }, [system, userId])

  const monthDays = useMemo(() => {
    const firstDay = new Date(month.getFullYear(), month.getMonth(), 1)
    const start = new Date(firstDay)
    start.setDate(1 - firstDay.getDay())
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start)
      date.setDate(start.getDate() + index)
      return date
    })
  }, [month])

  const monthEvents = records.filter((event) => event.event_date?.startsWith(
    `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`,
  ))
  const selectedEvents = records.filter((event) => event.event_date === selectedDate)
  const currentCard = records[cardIndex]
  const monthKey = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`
  const monthStart = `${monthKey}-01`
  const currencyRecords = records.filter((entry) => (entry.currency || 'USD') === dashboardCurrency)
  const monthRecords = currencyRecords.filter((entry) => entry.spent_on?.startsWith(monthKey))
  const totalIncome = currencyRecords.filter((entry) => entry.kind === 'income').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const totalExpenses = currencyRecords.filter((entry) => entry.kind === 'expense').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const today = localDateString(new Date())
  const dateRange = (period) => {
    const now = new Date()
    if (period === 'today' || period === 'day') return [today, today]
    if (period === 'week') {
      const start = new Date(now)
      start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
      return [localDateString(start), today]
    }
    if (period === 'last_month') {
      const start = new Date(month.getFullYear(), month.getMonth() - 1, 1)
      return [localDateString(start), localDateString(new Date(month.getFullYear(), month.getMonth(), 0))]
    }
    if (period === 'year') return [`${month.getFullYear()}-01-01`, `${month.getFullYear()}-12-31`]
    if (period === 'custom') return [dashboardFrom || '0000-01-01', dashboardTo || '9999-12-31']
    return [monthStart, localDateString(new Date(month.getFullYear(), month.getMonth() + 1, 0))]
  }
  const [dashboardStart, dashboardEnd] = dateRange(dashboardPeriod)
  const dashboardEntries = currencyRecords.filter((entry) => entry.spent_on >= dashboardStart && entry.spent_on <= dashboardEnd)
  const dashboardIncome = dashboardEntries.filter((entry) => entry.kind === 'income').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const dashboardExpenses = dashboardEntries.filter((entry) => entry.kind === 'expense').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const previousDashboardRange = dashboardPeriod === 'custom' && (!dashboardFrom || !dashboardTo)
    ? null
    : previousPeriodRange(dashboardPeriod, dashboardStart, dashboardEnd)
  const previousDashboardEntries = previousDashboardRange
    ? currencyRecords.filter((entry) => entry.spent_on >= previousDashboardRange[0] && entry.spent_on <= previousDashboardRange[1])
    : []
  const previousDashboardIncome = previousDashboardEntries.filter((entry) => entry.kind === 'income').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const previousDashboardExpenses = previousDashboardEntries.filter((entry) => entry.kind === 'expense').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const weekStartDate = new Date()
  weekStartDate.setDate(weekStartDate.getDate() - ((weekStartDate.getDay() + 6) % 7))
  const weekStart = localDateString(weekStartDate)
  const reportEntries = currencyRecords.filter((entry) => {
    if (reportPeriod === 'day') return entry.spent_on === today
    if (reportPeriod === 'week') return entry.spent_on >= weekStart && entry.spent_on <= today
    if (reportPeriod === 'year') return entry.spent_on?.startsWith(String(month.getFullYear()))
    if (reportPeriod === 'custom') return entry.spent_on >= (dashboardFrom || '0000-01-01') && entry.spent_on <= (dashboardTo || '9999-12-31')
    return entry.spent_on?.startsWith(monthKey)
  })
  const filteredBudgetRecords = records.filter((entry) => (
    (entry.currency || 'USD') === dashboardCurrency
    && entry.spent_on >= dashboardStart
    && entry.spent_on <= dashboardEnd
  )).filter((entry) => {
    const query = budgetSearch.trim().toLowerCase()
    if (transactionType !== 'all' && entry.kind !== transactionType) return false
    if (transactionCategory !== 'all' && `${entry.category}|${entry.subcategory || ''}` !== transactionCategory) return false
    if (transactionPaymentMethod !== 'all' && entry.payment_method !== transactionPaymentMethod) return false
    if (query && ![entry.title, entry.category, entry.subcategory, entry.description, entry.source, entry.payment_method, entry.kind, entry.spent_on, entry.currency, ...(entry.tags || [])]
      .some((value) => String(value || '').toLowerCase().includes(query))) return false
    return true
  }).sort((a, b) => {
    if (transactionSort === 'oldest') return a.spent_on.localeCompare(b.spent_on)
    if (transactionSort === 'highest') return Number(b.amount) - Number(a.amount)
    if (transactionSort === 'lowest') return Number(a.amount) - Number(b.amount)
    if (transactionSort === 'category') return a.category.localeCompare(b.category) || a.spent_on.localeCompare(b.spent_on)
    return b.spent_on.localeCompare(a.spent_on)
  })
  const transactionPageSize = 25
  const transactionPageCount = Math.max(1, Math.ceil(filteredBudgetRecords.length / transactionPageSize))
  const visibleBudgetRecords = filteredBudgetRecords.slice(
    (transactionPage - 1) * transactionPageSize,
    transactionPage * transactionPageSize,
  )

  const reportIncome = reportEntries.filter((entry) => entry.kind === 'income').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const reportExpenses = reportEntries.filter((entry) => entry.kind === 'expense').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const monthlyBudgetLimits = budgetLimits.filter((limit) => limit.month_start === monthStart && (limit.currency || 'USD') === dashboardCurrency)
  const categorySpending = monthlyBudgetLimits.map((limit) => {
    const spent = monthRecords
      .filter((entry) => entry.kind === 'expense' && entry.category.toLowerCase() === limit.category.toLowerCase())
      .reduce((sum, entry) => sum + Number(entry.amount), 0)
    return { ...limit, spent, ratio: spent / Number(limit.amount) }
  })
  const spendingByCategory = Object.entries(reportEntries
    .filter((entry) => entry.kind === 'expense')
    .reduce((totals, entry) => {
      totals[entry.category] = (totals[entry.category] || 0) + Number(entry.amount)
      return totals
    }, {}))
    .sort((a, b) => b[1] - a[1])
  const dashboardChartMaximum = Math.max(dashboardIncome, dashboardExpenses, previousDashboardIncome, previousDashboardExpenses, 1)
  const transactionCategories = budgetCategories.filter((category) => category.kind === (form.kind || 'expense') && category.parent_name === '' && category.enabled)
  const transactionSubcategories = budgetCategories.filter((category) => (
    category.kind === (form.kind || 'expense')
    && category.parent_name === form.category
    && category.enabled
  ))
  const existingTransactionCategories = [...new Map(currencyRecords.map((entry) => [
    `${entry.category}|${entry.subcategory || ''}`,
    { category: entry.category, subcategory: entry.subcategory || '' },
  ])).values()]
  const existingPaymentMethods = [...new Set(currencyRecords.map((entry) => entry.payment_method).filter(Boolean))]
  const availableCurrencies = [...new Set([
    PRIMARY_CURRENCY,
    ...records.map((entry) => entry.currency || 'USD'),
    ...budgetLimits.map((limit) => limit.currency || 'USD'),
    ...savingsGoals.map((goal) => goal.currency || 'USD'),
    ...recurringRules.map((rule) => rule.currency || 'USD'),
  ])]
  const totalSavings = savingsGoals
    .filter((goal) => (goal.currency || 'USD') === dashboardCurrency)
    .reduce((sum, goal) => sum + Number(goal.saved_amount), 0)
  const remainingCategoryBudget = categorySpending.length
    ? categorySpending.reduce((sum, limit) => sum + Number(limit.amount) - limit.spent, 0)
    : null

  function changeForm(event) {
    const { name, value } = event.target
    setForm((current) => ({ ...current, [name]: value }))
  }

  async function saveRecord(event, values, id) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const result = id
        ? await supabase.from(tables[system]).update(values).eq('id', id).select('*').single()
        : await supabase.from(tables[system]).insert({ ...values, user_id: userId }).select('*').single()

      if (result.error) {
        console.error(`Could not save ${system} record:`, result.error)
        setError(`Could not save this ${systemTitles[system].toLowerCase()} item. Please try again.`)
      } else {
        setRecords((current) => id
          ? current.map((record) => record.id === id ? result.data : record)
          : [result.data, ...current])
        setForm({})
        if (system === 'budget') {
          setBudgetEditingId(null)
          setTransactionPage(1)
        }
        if (system === 'flashcards') {
          setCardIndex(0)
          setShowAnswer(false)
        }
      }
    } catch (saveError) {
      console.error(`Could not save ${system} record:`, saveError)
      setError(`Could not save this ${systemTitles[system].toLowerCase()} item. Check your connection and try again.`)
    } finally {
      setSaving(false)
    }
  }

  async function deleteRecord(id) {
    if (system === 'budget' && !window.confirm('Delete this transaction? This cannot be undone.')) return
    try {
      const { error: deleteError } = await supabase.from(tables[system]).delete().eq('id', id)
      if (deleteError) {
        console.error(`Could not delete ${system} record:`, deleteError)
        setError('Could not delete this item. Please try again.')
        return
      }
      if (system === 'flashcards') {
        setCardIndex((current) => Math.min(current, Math.max(0, records.length - 2)))
        setShowAnswer(false)
      }
      setRecords((current) => current.filter((record) => record.id !== id))
      if (system === 'budget') setTransactionPage(1)
    } catch (deleteError) {
      console.error(`Could not delete ${system} record:`, deleteError)
      setError('Could not delete this item. Check your connection and try again.')
    }
  }

  async function saveBudgetLimit(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const { data, error: saveError } = await supabase
        .from('budget_monthly_limits')
        .upsert({
          user_id: userId,
          category: limitForm.category.trim(),
          month_start: monthStart,
          amount: Number(limitForm.amount),
          currency: dashboardCurrency,
        }, { onConflict: 'user_id,category,month_start,currency' })
        .select('*')
        .single()
      if (saveError) throw saveError
      setBudgetLimits((current) => [
        data,
        ...current.filter((limit) => limit.id !== data.id),
      ])
      setLimitForm({})
    } catch (saveError) {
      console.error('Could not save monthly budget:', saveError)
      setError('Could not save this monthly budget. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function saveSavingsGoal(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    const values = {
      name: goalForm.name.trim(),
      target_amount: Number(goalForm.target_amount),
      saved_amount: Number(goalForm.saved_amount || 0),
      target_date: goalForm.target_date || null,
      currency: goalForm.currency || dashboardCurrency,
    }
    try {
      const result = goalForm.id
        ? await supabase.from('budget_savings_goals').update(values).eq('id', goalForm.id).select('*').single()
        : await supabase.from('budget_savings_goals').insert({ ...values, user_id: userId }).select('*').single()
      if (result.error) throw result.error
      setSavingsGoals((current) => goalForm.id
        ? current.map((goal) => goal.id === goalForm.id ? result.data : goal)
        : [result.data, ...current])
      setGoalForm({})
    } catch (saveError) {
      console.error('Could not save savings goal:', saveError)
      setError('Could not save this savings goal. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function saveRecurringRule(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const { data, error: saveError } = await supabase
        .from('budget_recurring')
        .insert({
          user_id: userId,
          kind: recurringForm.kind || 'expense',
          amount: Number(recurringForm.amount),
          category: recurringForm.category.trim(),
          title: (recurringForm.title || '').trim() || recurringForm.category.trim(),
          description: (recurringForm.description || '').trim(),
          source: (recurringForm.source || '').trim(),
          frequency: recurringForm.frequency || 'monthly',
          next_due_on: recurringForm.next_due_on || today,
          currency: PRIMARY_CURRENCY,
        })
        .select('*')
        .single()
      if (saveError) throw saveError
      setRecurringRules((current) => [...current, data].sort((a, b) => a.next_due_on.localeCompare(b.next_due_on)))
      setRecurringForm({})
    } catch (saveError) {
      console.error('Could not save recurring transaction:', saveError)
      setError('Could not save this recurring transaction. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function deleteBudgetItem(table, id, updateItems) {
    try {
      const { error: deleteError } = await supabase.from(table).delete().eq('id', id)
      if (deleteError) throw deleteError
      updateItems((current) => current.filter((item) => item.id !== id))
    } catch (deleteError) {
      console.error(`Could not delete ${table} item:`, deleteError)
      setError('Could not delete this item. Please try again.')
    }
  }

  async function toggleRecurringRule(rule) {
    try {
      const { data, error: updateError } = await supabase
        .from('budget_recurring')
        .update({ active: !rule.active })
        .eq('id', rule.id)
        .select('*')
        .single()
      if (updateError) throw updateError
      setRecurringRules((current) => current.map((item) => item.id === rule.id ? data : item))
    } catch (updateError) {
      console.error('Could not update recurring transaction:', updateError)
      setError('Could not update this recurring transaction. Please try again.')
    }
  }

  async function saveCategory(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    const values = {
      user_id: userId,
      kind: categoryForm.kind,
      name: categoryForm.name.trim(),
      parent_name: categoryForm.parent_name || '',
      icon: categoryForm.icon || '',
      color: categoryForm.color || '#6486b2',
      is_default: false,
    }
    try {
      const result = categoryForm.id
        ? await supabase.from('budget_categories').update({ name: values.name, icon: values.icon, color: values.color }).eq('id', categoryForm.id).select('*').single()
        : await supabase.from('budget_categories').insert(values).select('*').single()
      if (result.error) throw result.error
      setBudgetCategories((current) => categoryForm.id
        ? current.map((category) => {
          if (category.id === categoryForm.id) return result.data
          if (category.parent_name === categoryForm.name && category.kind === result.data.kind && categoryForm.parent_name === '') {
            return { ...category, parent_name: result.data.name }
          }
          return category
        })
        : [...current, result.data].sort((a, b) => a.kind.localeCompare(b.kind) || a.parent_name.localeCompare(b.parent_name) || a.name.localeCompare(b.name)))
      setCategoryForm({ kind: 'expense', parent_name: '' })
    } catch (saveError) {
      console.error('Could not save budget category:', saveError)
      setError('Could not save this category. Check for a duplicate name or run the latest supabase/schema.sql.')
    } finally {
      setSaving(false)
    }
  }

  async function toggleCategory(category) {
    try {
      const { data, error: updateError } = await supabase
        .from('budget_categories')
        .update({ enabled: !category.enabled })
        .eq('id', category.id)
        .select('*')
        .single()
      if (updateError) throw updateError
      setBudgetCategories((current) => current.map((item) => item.id === category.id ? data : item))
    } catch (updateError) {
      console.error('Could not update budget category:', updateError)
      setError('Could not update this category. Please try again.')
    }
  }

  async function deleteCategory(category) {
    if (budgetCategories.some((item) => item.parent_name === category.name && item.kind === category.kind)) {
      setError('Remove or disable this category’s subcategories before deleting it.')
      return
    }
    try {
      const { error: deleteError } = await supabase.from('budget_categories').delete().eq('id', category.id)
      if (deleteError) throw deleteError
      setBudgetCategories((current) => current.filter((item) => item.id !== category.id))
    } catch (deleteError) {
      console.error('Could not delete budget category:', deleteError)
      setError('Could not delete this category. Historical transactions are preserved.')
    }
  }

  function exportBudgetCsv() {
    const columns = ['Date', 'Type', 'Title', 'Category', 'Subcategory', 'Description', 'Source', 'Payment method', 'Tags', 'Amount', 'Currency']
    const rows = filteredBudgetRecords.map((record) => [
      record.spent_on,
      record.kind,
      record.title,
      record.category,
      record.subcategory,
      record.description,
      record.source,
      record.payment_method,
      (record.tags || []).join('; '),
      record.amount,
      record.currency || 'USD',
    ])
    const csv = [columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `budget-${dashboardPeriod}-${localDateString(new Date())}.csv`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function heading(description, action) {
    return (
      <div className="page-heading tools-heading">
        <div>
          <div className="date-eyebrow">MY WORKSPACE</div>
          <h1>{systemTitles[system]}</h1>
          <p className="page-subtitle">{description}</p>
        </div>
        {action}
      </div>
    )
  }

  function feedback() {
    return (
      <>
        {loading && <p className="tools-feedback">Loading your {systemTitles[system].toLowerCase()}…</p>}
        {error && <p className="storage-error" role="alert">{error}</p>}
      </>
    )
  }

  return (
    <div className="workspace-tools">
      {system === 'budget' && (
        <>
          {heading('A clear picture of your income, spending, and savings.', (
            <button className="save-button" type="button" onClick={exportBudgetCsv}>Export CSV</button>
          ))}
          <div className="budget-month-toolbar">
            <label className="budget-dashboard-period">Dashboard
              <select value={dashboardPeriod} onChange={(event) => { setDashboardPeriod(event.target.value); setTransactionPage(1) }}>
                <option value="today">Today</option><option value="week">This week</option><option value="month">This month</option>
                <option value="last_month">Last month</option><option value="year">This year</option><option value="custom">Custom range</option>
              </select>
            </label>
            <label className="budget-dashboard-period">Currency
              <select value={dashboardCurrency} onChange={(event) => { setDashboardCurrency(event.target.value); setTransactionPage(1) }}>
                {availableCurrencies.map((code) => <option key={code} value={code}>{code}{code === PRIMARY_CURRENCY ? ' · primary' : ' · existing records'}</option>)}
              </select>
            </label>
            {dashboardPeriod === 'custom' && <>
              <input aria-label="Dashboard start date" type="date" value={dashboardFrom} onChange={(event) => { setDashboardFrom(event.target.value); setTransactionPage(1) }} />
              <input aria-label="Dashboard end date" type="date" value={dashboardTo} onChange={(event) => { setDashboardTo(event.target.value); setTransactionPage(1) }} />
            </>}
            <button className="cancel-button" type="button" onClick={() => { setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1)); setTransactionPage(1) }} aria-label="Previous month">‹</button>
            <strong>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
            <button className="cancel-button" type="button" onClick={() => { setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1)); setTransactionPage(1) }} aria-label="Next month">›</button>
            <button className="text-button" type="button" onClick={() => { setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1)); setTransactionPage(1) }}>This month</button>
          </div>
          <div className="tools-summary-row budget-summary-row">
            <article className="tools-summary"><span>Net recorded balance</span><strong>{currency(totalIncome - totalExpenses, dashboardCurrency)}</strong></article>
            <article className="tools-summary"><span>Income in period</span><strong>{currency(dashboardIncome, dashboardCurrency)}</strong></article>
            <article className="tools-summary"><span>Expenses in period</span><strong>{currency(dashboardExpenses, dashboardCurrency)}</strong></article>
            <article className="tools-summary"><span>Net in period</span><strong>{currency(dashboardIncome - dashboardExpenses, dashboardCurrency)}</strong></article>
            <article className="tools-summary"><span>Savings goals</span><strong>{currency(totalSavings, dashboardCurrency)}</strong></article>
            <article className="tools-summary"><span>Remaining category budgets</span><strong>{remainingCategoryBudget == null ? '—' : currency(remainingCategoryBudget, dashboardCurrency)}</strong></article>
          </div>
          <p className="budget-footnote">Dashboard totals are separated by currency. Historical USD entries are shown as USD and are not converted.</p>
          <section className="tools-panel">
            <h2>Income vs. expenses</h2>
            {[
              {
                label: dashboardPeriod === 'custom' ? 'Selected period' : dashboardPeriod.replace('_', ' '),
                income: dashboardIncome,
                expenses: dashboardExpenses,
              },
              ...(previousDashboardRange ? [{
                label: 'Previous period',
                income: previousDashboardIncome,
                expenses: previousDashboardExpenses,
              }] : []),
            ].map((item) => (
              <div className="budget-month-comparison" key={item.label}>
                <strong>{item.label}</strong>
                <div><span>Income</span><div className="budget-chart-track"><i className="budget-income-bar" style={{ width: `${item.income / dashboardChartMaximum * 100}%` }} /></div><b>{currency(item.income, dashboardCurrency)}</b></div>
                <div><span>Expenses</span><div className="budget-chart-track"><i className="is-over-budget" style={{ width: `${item.expenses / dashboardChartMaximum * 100}%` }} /></div><b>{currency(item.expenses, dashboardCurrency)}</b></div>
              </div>
            ))}
          </section>
          <section className="tools-panel">
            <h2>{budgetEditingId ? 'Edit transaction' : 'Add a transaction'}</h2>
            <form className="tools-form" onSubmit={(event) => saveRecord(event, {
              kind: form.kind || 'expense',
              amount: Number(form.amount),
              category: form.category.trim(),
              subcategory: form.subcategory || '',
              title: form.title.trim(),
              description: (form.description || '').trim(),
              source: (form.source || '').trim(),
              payment_method: form.payment_method || '',
              tags: (form.tags || '').split(',').map((tag) => tag.trim()).filter(Boolean),
              currency: form.currency || PRIMARY_CURRENCY,
              spent_on: form.spent_on || localDateString(new Date()),
            }, budgetEditingId)}>
              <label>Type<select name="kind" value={form.kind || 'expense'} onChange={(event) => setForm((current) => ({ ...current, kind: event.target.value, category: '', subcategory: '' }))}><option value="expense">Expense</option><option value="income">Income</option></select></label>
              <label>Amount ({form.currency || PRIMARY_CURRENCY})<input name="amount" type="number" min="0.01" step="0.01" required value={form.amount || ''} onChange={changeForm} placeholder="0.00" /></label>
              <label>Category<select name="category" required value={form.category || ''} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value, subcategory: '' }))}><option value="">Choose category</option>{form.category && !transactionCategories.some((category) => category.name === form.category) && <option value={form.category}>{form.category} · disabled</option>}{transactionCategories.map((category) => <option key={category.id} value={category.name}>{category.icon ? `${category.icon} ` : ''}{category.name}</option>)}</select></label>
              <label>Subcategory<select name="subcategory" value={form.subcategory || ''} disabled={!transactionSubcategories.length} onChange={changeForm}><option value="">No subcategory</option>{form.subcategory && !transactionSubcategories.some((category) => category.name === form.subcategory) && <option value={form.subcategory}>{form.subcategory} · disabled</option>}{transactionSubcategories.map((category) => <option key={category.id} value={category.name}>{category.icon ? `${category.icon} ` : ''}{category.name}</option>)}</select></label>
              <label>Date<input name="spent_on" type="date" required value={form.spent_on || localDateString(new Date())} onChange={changeForm} /></label>
              <label>Title<input name="title" required value={form.title || ''} onChange={changeForm} placeholder="e.g. Weekly groceries" /></label>
              {form.kind === 'income' && <label>Income source<input name="source" value={form.source || ''} onChange={changeForm} placeholder="e.g. Acme salary" /></label>}
              <label>Payment method<select name="payment_method" value={form.payment_method || ''} onChange={changeForm}><option value="">Not specified</option>{['Cash', 'Debit Card', 'Credit Card', 'Bank Transfer', 'Mobile Wallet', 'QR Payment', 'Other'].map((method) => <option key={method}>{method}</option>)}</select></label>
              <label>Description<input name="description" value={form.description || ''} onChange={changeForm} placeholder="Optional details" /></label>
              <label>Tags<input name="tags" value={form.tags || ''} onChange={changeForm} placeholder="Separate with commas" /></label>
              <div className="tools-form-wide tools-form-actions">
                {budgetEditingId && <button className="cancel-button" type="button" onClick={() => { setBudgetEditingId(null); setForm({}) }}>Cancel</button>}
                <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : budgetEditingId ? 'Save changes' : 'Add transaction'}</button>
              </div>
            </form>
          </section>
          <section className="tools-panel">
            <div className="budget-section-heading">
              <h2>Transactions <span className="task-total">{filteredBudgetRecords.length}</span></h2>
              <label className="budget-search">Search<input type="search" value={budgetSearch} onChange={(event) => { setBudgetSearch(event.target.value); setTransactionPage(1) }} placeholder="Category, note, date…" /></label>
            </div>
            <div className="budget-transaction-filters">
              <label>Type<select value={transactionType} onChange={(event) => { setTransactionType(event.target.value); setTransactionPage(1) }}><option value="all">All types</option><option value="income">Income</option><option value="expense">Expenses</option></select></label>
              <label>Category<select value={transactionCategory} onChange={(event) => { setTransactionCategory(event.target.value); setTransactionPage(1) }}><option value="all">All categories</option>{existingTransactionCategories.map((item) => {
                const value = `${item.category}|${item.subcategory}`
                return <option key={value} value={value}>{item.category}{item.subcategory && ` / ${item.subcategory}`}</option>
              })}</select></label>
              <label>Payment method<select value={transactionPaymentMethod} onChange={(event) => { setTransactionPaymentMethod(event.target.value); setTransactionPage(1) }}><option value="all">All methods</option>{existingPaymentMethods.map((method) => <option key={method} value={method}>{method}</option>)}</select></label>
              <label>Sort<select value={transactionSort} onChange={(event) => { setTransactionSort(event.target.value); setTransactionPage(1) }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="highest">Highest amount</option><option value="lowest">Lowest amount</option><option value="category">Category</option></select></label>
            </div>
            {visibleBudgetRecords.length > 0 ? <div className="tools-list">{visibleBudgetRecords.map((record) => (
              <article className="tools-list-row" key={record.id}>
                <div><strong>{record.title || record.description || record.category}</strong><span>{record.kind === 'income' ? 'Income' : 'Expense'} · {record.category}{record.subcategory && ` / ${record.subcategory}`} · {new Date(`${record.spent_on}T00:00:00`).toLocaleDateString()}{record.source && ` · ${record.source}`}{record.payment_method && ` · ${record.payment_method}`}</span></div>
                <strong className={record.kind === 'income' ? 'tools-income' : 'tools-expense'}>{record.kind === 'income' ? '+' : '−'}{currency(record.amount, record.currency || 'USD')}</strong>
                <button className="text-button" type="button" onClick={() => { setBudgetEditingId(record.id); setForm({ kind: record.kind, amount: String(record.amount), title: record.title || record.description || '', category: record.category, subcategory: record.subcategory || '', description: record.description, source: record.source || '', payment_method: record.payment_method || '', tags: (record.tags || []).join(', '), currency: record.currency || 'USD', spent_on: record.spent_on }) }}>Edit</button>
                <button className="delete-task" type="button" onClick={() => deleteRecord(record.id)} aria-label={`Delete ${record.title || record.category}`}><span aria-hidden="true">×</span></button>
              </article>
            ))}</div> : !loading && <p className="tools-empty">{budgetSearch ? 'No transactions match your filters.' : 'No transactions in this date range yet.'}</p>}
            {transactionPageCount > 1 && <div className="budget-pagination">
              <button className="cancel-button" type="button" disabled={transactionPage === 1} onClick={() => setTransactionPage((page) => page - 1)}>Previous</button>
              <span>Page {transactionPage} of {transactionPageCount}</span>
              <button className="cancel-button" type="button" disabled={transactionPage === transactionPageCount} onClick={() => setTransactionPage((page) => page + 1)}>Next</button>
            </div>}
          </section>
          <section className="tools-panel">
            <div className="budget-section-heading"><h2>Spending report</h2>
              <label className="budget-report-select">Period<select value={reportPeriod} onChange={(event) => setReportPeriod(event.target.value)}><option value="day">Today</option><option value="week">This week</option><option value="month">Selected month</option><option value="year">Selected year</option><option value="custom">Custom range</option></select></label>
            </div>
            {reportPeriod === 'custom' && <div className="budget-transaction-filters"><label>From<input type="date" value={dashboardFrom} onChange={(event) => { setDashboardFrom(event.target.value); setTransactionPage(1) }} /></label><label>To<input type="date" value={dashboardTo} onChange={(event) => { setDashboardTo(event.target.value); setTransactionPage(1) }} /></label></div>}
            <div className="budget-report-totals"><span>Income <strong>{currency(reportIncome)}</strong></span><span>Expenses <strong>{currency(reportExpenses)}</strong></span><span>Net <strong>{currency(reportIncome - reportExpenses)}</strong></span></div>
            <div className="budget-chart" aria-label="Expenses by category">
              {spendingByCategory.length ? spendingByCategory.map(([category, amount]) => {
                const highest = spendingByCategory[0][1]
                return <div className="budget-chart-row" key={category}><span>{category}</span><div className="budget-chart-track"><i style={{ width: `${Math.max(4, amount / highest * 100)}%` }} /></div><strong>{currency(amount)}</strong></div>
              }) : <p className="tools-empty">Category spending will appear here once you add expenses.</p>}
            </div>
          </section>
          <section className="tools-panel">
            <h2>{categoryForm.id ? 'Edit category' : 'Categories & subcategories'}</h2>
            <form className="tools-form budget-small-form" onSubmit={saveCategory}>
              <label>Type<select value={categoryForm.kind} onChange={(event) => setCategoryForm((current) => ({ ...current, kind: event.target.value, parent_name: '' }))}><option value="expense">Expense</option><option value="income">Income</option></select></label>
              <label>Parent category<select value={categoryForm.parent_name || ''} disabled={Boolean(categoryForm.id)} onChange={(event) => setCategoryForm((current) => ({ ...current, parent_name: event.target.value }))}><option value="">Main category</option>{budgetCategories.filter((category) => category.kind === categoryForm.kind && category.parent_name === '').map((category) => <option key={category.id} value={category.name}>{category.name}</option>)}</select></label>
              <label>Category name<input required maxLength={60} value={categoryForm.name || ''} onChange={(event) => setCategoryForm((current) => ({ ...current, name: event.target.value }))} placeholder={categoryForm.parent_name ? 'e.g. Groceries' : 'e.g. Home & Family'} /></label>
              <label>Icon<input maxLength={4} value={categoryForm.icon || ''} onChange={(event) => setCategoryForm((current) => ({ ...current, icon: event.target.value }))} placeholder="Optional emoji" /></label>
              <label>Color<input type="color" value={categoryForm.color || '#6486b2'} onChange={(event) => setCategoryForm((current) => ({ ...current, color: event.target.value }))} /></label>
              <div className="tools-form-actions">
                {categoryForm.id && <button className="cancel-button" type="button" onClick={() => setCategoryForm({ kind: 'expense', parent_name: '' })}>Cancel</button>}
                <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : categoryForm.id ? 'Save category' : 'Add category'}</button>
              </div>
            </form>
            <div className="budget-category-list">
              {budgetCategories.filter((category) => category.parent_name === '').map((parent) => {
                const children = budgetCategories.filter((category) => category.kind === parent.kind && category.parent_name === parent.name)
                return <div className={`budget-category-group ${parent.enabled ? '' : 'is-disabled'}`} key={parent.id}>
                  <div className="budget-category-item">
                    <strong><i className="budget-category-color" style={{ backgroundColor: parent.color }} />{parent.icon && `${parent.icon} `}{parent.name}</strong><span>{parent.kind === 'income' ? 'Income' : 'Expense'}{parent.is_default ? ' · Default' : ''}</span>
                    <button className="text-button" type="button" onClick={() => setCategoryForm({ id: parent.id, kind: parent.kind, parent_name: '', name: parent.name, icon: parent.icon, color: parent.color })}>Edit</button>
                    <button className="text-button" type="button" onClick={() => toggleCategory(parent)}>{parent.enabled ? 'Disable' : 'Enable'}</button>
                    {!parent.is_default && <button className="delete-task" type="button" onClick={() => deleteCategory(parent)} aria-label={`Delete ${parent.name}`}><span aria-hidden="true">×</span></button>}
                  </div>
                  {children.map((child) => (
                    <div className={`budget-category-item budget-subcategory-item ${child.enabled ? '' : 'is-disabled'}`} key={child.id}>
                      <strong><i className="budget-category-color" style={{ backgroundColor: child.color }} />{child.icon && `${child.icon} `}{child.name}</strong><span>{child.is_default ? 'Default subcategory' : 'Custom subcategory'}</span>
                      <button className="text-button" type="button" onClick={() => setCategoryForm({ id: child.id, kind: child.kind, parent_name: child.parent_name, name: child.name, icon: child.icon, color: child.color })}>Edit</button>
                      <button className="text-button" type="button" onClick={() => toggleCategory(child)}>{child.enabled ? 'Disable' : 'Enable'}</button>
                      {!child.is_default && <button className="delete-task" type="button" onClick={() => deleteCategory(child)} aria-label={`Delete ${child.name}`}><span aria-hidden="true">×</span></button>}
                    </div>
                  ))}
                </div>
              })}
            </div>
            <datalist id="budget-categories">
              {budgetCategories
                .filter((category) => category.kind === 'expense' && category.parent_name === '' && category.enabled)
                .map((category) => <option key={category.id} value={category.name} />)}
            </datalist>
            <p className="budget-footnote">Deleting a custom category leaves existing transactions and their saved category names intact.</p>
          </section>
          <section className="tools-panel">
            <h2>Monthly category budgets</h2>
            <form className="tools-form budget-small-form" onSubmit={saveBudgetLimit}>
              <label>Category<input name="category" list="budget-categories" required value={limitForm.category || ''} onChange={(event) => setLimitForm((current) => ({ ...current, category: event.target.value }))} placeholder="e.g. Food" /></label>
              <label>Monthly limit ({dashboardCurrency})<input name="amount" type="number" min="0.01" step="0.01" required value={limitForm.amount || ''} onChange={(event) => setLimitForm((current) => ({ ...current, amount: event.target.value }))} placeholder="0.00" /></label>
              <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : `Set limit for ${month.toLocaleDateString(undefined, { month: 'short' })}`}</button>
            </form>
            {categorySpending.length > 0 ? <div className="budget-limits-list">{categorySpending.map((limit) => {
              const percent = Math.round(limit.ratio * 100)
              const alert = percent >= 100 ? 'Limit reached' : percent >= 80 ? '80% used' : percent >= 50 ? '50% used' : ''
              return <article className="budget-limit-row" key={limit.id}>
                <div className="budget-limit-copy"><strong>{limit.category}</strong><span>{currency(limit.spent, limit.currency || 'USD')} of {currency(limit.amount, limit.currency || 'USD')}{alert && <b className={percent >= 100 ? 'budget-alert budget-alert-danger' : 'budget-alert'}>{alert}</b>}</span></div>
                <div className="budget-chart-track"><i className={percent >= 100 ? 'is-over-budget' : ''} style={{ width: `${Math.min(percent, 100)}%` }} /></div>
                <button className="delete-task" type="button" onClick={() => deleteBudgetItem('budget_monthly_limits', limit.id, setBudgetLimits)} aria-label={`Delete ${limit.category} budget`}><span aria-hidden="true">×</span></button>
              </article>
            })}</div> : <p className="tools-empty">Set a category limit to get 50%, 80%, and 100% spending alerts.</p>}
          </section>
          <section className="tools-panel">
            <h2>{goalForm.id ? 'Edit savings goal' : 'Savings goals'}</h2>
            <form className="tools-form" onSubmit={saveSavingsGoal}>
              <label>Goal name<input required value={goalForm.name || ''} onChange={(event) => setGoalForm((current) => ({ ...current, name: event.target.value }))} placeholder="e.g. Emergency fund" /></label>
              <label>Target amount ({goalForm.currency || dashboardCurrency})<input type="number" min="0.01" step="0.01" required value={goalForm.target_amount || ''} onChange={(event) => setGoalForm((current) => ({ ...current, target_amount: event.target.value }))} placeholder="0.00" /></label>
              <label>Already saved ({goalForm.currency || dashboardCurrency})<input type="number" min="0" step="0.01" value={goalForm.saved_amount || ''} onChange={(event) => setGoalForm((current) => ({ ...current, saved_amount: event.target.value }))} placeholder="0.00" /></label>
              <label>Target date<input type="date" value={goalForm.target_date || ''} onChange={(event) => setGoalForm((current) => ({ ...current, target_date: event.target.value }))} /></label>
              <div className="tools-form-wide tools-form-actions">
                {goalForm.id && <button className="cancel-button" type="button" onClick={() => setGoalForm({})}>Cancel</button>}
                <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : goalForm.id ? 'Save goal' : 'Add savings goal'}</button>
              </div>
            </form>
            {savingsGoals.length > 0 && <div className="budget-limits-list">{savingsGoals.map((goal) => {
              const percent = Math.min(100, Number(goal.saved_amount) / Number(goal.target_amount) * 100)
              return <article className="budget-limit-row" key={goal.id}>
                <div className="budget-limit-copy"><strong>{goal.name}</strong><span>{currency(goal.saved_amount, goal.currency || 'USD')} saved of {currency(goal.target_amount, goal.currency || 'USD')}{goal.target_date && ` · target ${new Date(`${goal.target_date}T00:00:00`).toLocaleDateString()}`}</span></div>
                <div className="budget-chart-track"><i className="budget-goal-progress" style={{ width: `${percent}%` }} /></div>
                <button className="text-button" type="button" onClick={() => setGoalForm({ id: goal.id, name: goal.name, target_amount: String(goal.target_amount), saved_amount: String(goal.saved_amount), target_date: goal.target_date || '', currency: goal.currency || 'USD' })}>Edit</button>
                <button className="delete-task" type="button" onClick={() => deleteBudgetItem('budget_savings_goals', goal.id, setSavingsGoals)} aria-label={`Delete ${goal.name}`}><span aria-hidden="true">×</span></button>
              </article>
            })}</div>}
          </section>
          <section className="tools-panel">
            <h2>Recurring transactions</h2>
            <form className="tools-form" onSubmit={saveRecurringRule}>
              <label>Type<select value={recurringForm.kind || 'expense'} onChange={(event) => setRecurringForm((current) => ({ ...current, kind: event.target.value }))}><option value="expense">Expense</option><option value="income">Income</option></select></label>
              <label>Amount (MMK)<input type="number" min="0.01" step="0.01" required value={recurringForm.amount || ''} onChange={(event) => setRecurringForm((current) => ({ ...current, amount: event.target.value }))} placeholder="0.00" /></label>
              <label>Category<input list="budget-categories" required value={recurringForm.category || ''} onChange={(event) => setRecurringForm((current) => ({ ...current, category: event.target.value }))} placeholder="e.g. Bills" /></label>
              <label>Frequency<select value={recurringForm.frequency || 'monthly'} onChange={(event) => setRecurringForm((current) => ({ ...current, frequency: event.target.value }))}><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></label>
              <label>First / next date<input type="date" required value={recurringForm.next_due_on || today} onChange={(event) => setRecurringForm((current) => ({ ...current, next_due_on: event.target.value }))} /></label>
              <label>Description<input value={recurringForm.description || ''} onChange={(event) => setRecurringForm((current) => ({ ...current, description: event.target.value }))} placeholder="Optional details" /></label>
              {recurringForm.kind === 'income' && <label>Income source<input value={recurringForm.source || ''} onChange={(event) => setRecurringForm((current) => ({ ...current, source: event.target.value }))} placeholder="e.g. Salary" /></label>}
              <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add recurring rule'}</button>
            </form>
            {recurringRules.length > 0 && <div className="budget-limits-list">{recurringRules.map((rule) => (
              <article className="tools-list-row" key={rule.id}>
                <div><strong>{rule.title || rule.description || rule.category} · {rule.frequency}</strong><span>{rule.category}{rule.source && ` · ${rule.source}`} · next {rule.next_due_on}{!rule.active && ' · paused'}</span></div>
                <strong className={rule.kind === 'income' ? 'tools-income' : 'tools-expense'}>{rule.kind === 'income' ? '+' : '−'}{currency(rule.amount, rule.currency || 'USD')}</strong>
                <button className="text-button" type="button" onClick={() => toggleRecurringRule(rule)}>{rule.active ? 'Pause' : 'Resume'}</button>
                <button className="delete-task" type="button" onClick={() => deleteBudgetItem('budget_recurring', rule.id, setRecurringRules)} aria-label={`Delete recurring ${rule.category}`}><span aria-hidden="true">×</span></button>
              </article>
            ))}</div>}
            <p className="budget-footnote">Due recurring transactions are added automatically when you open this tracker.</p>
          </section>
        </>
      )}

      {system === 'calendar' && (
        <>
          {heading('Plan events and keep an eye on what’s ahead.')}
          <section className="tools-panel calendar-panel">
            <div className="calendar-toolbar">
              <button className="cancel-button" type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">‹</button>
              <h2>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
              <button className="cancel-button" type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">›</button>
              <button className="text-button" type="button" onClick={() => { const today = new Date(); setMonth(new Date(today.getFullYear(), today.getMonth(), 1)); setSelectedDate(localDateString(today)) }}>Today</button>
            </div>
            <div className="calendar-grid" role="grid" aria-label="Calendar">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => <span className="calendar-weekday" key={day}>{day}</span>)}
              {monthDays.map((date) => {
                const dateValue = localDateString(date)
                const hasEvents = monthEvents.some((event) => event.event_date === dateValue)
                return (
                  <button
                    className={`calendar-day ${date.getMonth() !== month.getMonth() ? 'is-outside' : ''} ${dateValue === selectedDate ? 'is-selected' : ''} ${dateValue === localDateString(new Date()) ? 'is-today' : ''}`}
                    type="button"
                    key={dateValue}
                    onClick={() => setSelectedDate(dateValue)}
                    aria-label={`${date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}${hasEvents ? ', has events' : ''}`}
                  >
                    {date.getDate()}{hasEvents && <i />}
                  </button>
                )
              })}
            </div>
          </section>
          <section className="tools-panel">
            <h2>{new Date(`${selectedDate}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
            <form className="tools-form" onSubmit={(event) => saveRecord(event, {
              title: form.title.trim(),
              description: form.description.trim(),
              event_date: selectedDate,
              start_time: form.start_time || null,
            })}>
              <label>Event<input name="title" required value={form.title || ''} onChange={changeForm} placeholder="Event name" /></label>
              <label>Time<input name="start_time" type="time" value={form.start_time || ''} onChange={changeForm} /></label>
              <label className="tools-form-wide">Details<input name="description" value={form.description || ''} onChange={changeForm} placeholder="Optional details" /></label>
              <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add event'}</button>
            </form>
            {selectedEvents.length > 0 ? <div className="tools-list">{selectedEvents.map((event) => (
              <article className="tools-list-row" key={event.id}>
                <div><strong>{event.title}</strong><span>{event.start_time?.slice(0, 5) || 'All day'}{event.description && ` · ${event.description}`}</span></div>
                <button className="delete-task" type="button" onClick={() => deleteRecord(event.id)} aria-label={`Delete ${event.title}`}><span aria-hidden="true">×</span></button>
              </article>
            ))}</div> : !loading && <p className="tools-empty">Nothing planned for this day yet.</p>}
          </section>
        </>
      )}

      {system === 'notepad' && (
        <>
          {heading('Capture thoughts and keep your notes in one place.')}
          <section className="tools-panel">
            <h2>{form.id ? 'Edit note' : 'New note'}</h2>
            <form className="tools-form tools-note-form" onSubmit={(event) => saveRecord(event, {
              title: form.title.trim(),
              body: form.body || '',
              updated_at: new Date().toISOString(),
            }, form.id)}>
              <label className="tools-form-wide">Title<input name="title" required value={form.title || ''} onChange={changeForm} placeholder="Note title" /></label>
              <label className="tools-form-wide">Note<textarea name="body" rows={6} value={form.body || ''} onChange={changeForm} placeholder="Start writing…" /></label>
              <div className="tools-form-wide tools-form-actions">
                {form.id && <button className="cancel-button" type="button" onClick={() => setForm({})}>Cancel edit</button>}
                <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : form.id ? 'Save changes' : 'Save note'}</button>
              </div>
            </form>
          </section>
          <section className="tools-panel">
            <h2>Your notes <span className="task-total">{records.length}</span></h2>
            {records.length > 0 ? <div className="tools-note-grid">{records.map((note) => (
              <article className="tools-note-card" key={note.id}>
                <h3>{note.title}</h3>
                <p>{note.body || 'No note text.'}</p>
                <div className="tools-note-actions">
                  <span>{new Date(note.updated_at || note.created_at).toLocaleDateString()}</span>
                  <button className="text-button" type="button" onClick={() => setForm({ id: note.id, title: note.title, body: note.body })}>Edit</button>
                  <button className="delete-task" type="button" onClick={() => deleteRecord(note.id)} aria-label={`Delete ${note.title}`}><span aria-hidden="true">×</span></button>
                </div>
              </article>
            ))}</div> : !loading && <p className="tools-empty">Your saved notes will appear here.</p>}
          </section>
        </>
      )}

      {system === 'flashcards' && (
        <>
          {heading('Make flashcards, then flip through them to study.')}
          <section className="tools-panel">
            <h2>Create a flashcard</h2>
            <form className="tools-form" onSubmit={(event) => saveRecord(event, {
              question: form.question.trim(),
              answer: form.answer.trim(),
              deck: form.deck.trim() || 'General',
            })}>
              <label>Question<input name="question" required value={form.question || ''} onChange={changeForm} placeholder="Front of the card" /></label>
              <label>Deck<input name="deck" value={form.deck || ''} onChange={changeForm} placeholder="General" /></label>
              <label className="tools-form-wide">Answer<textarea name="answer" required rows={3} value={form.answer || ''} onChange={changeForm} placeholder="Back of the card" /></label>
              <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add flashcard'}</button>
            </form>
          </section>
          <section className="tools-panel">
            <h2>Study cards <span className="task-total">{records.length}</span></h2>
            {currentCard ? (
              <div className="flashcard-study">
                <span className="date-eyebrow">{currentCard.deck} · {cardIndex + 1} of {records.length}</span>
                <button className="flashcard-face" type="button" onClick={() => setShowAnswer((visible) => !visible)}>
                  <span>{showAnswer ? 'ANSWER' : 'QUESTION'}</span>
                  <strong>{showAnswer ? currentCard.answer : currentCard.question}</strong>
                  <small>Click to {showAnswer ? 'see question' : 'reveal answer'}</small>
                </button>
                <div className="flashcard-controls">
                  <button className="cancel-button" type="button" onClick={() => { setCardIndex((current) => (current - 1 + records.length) % records.length); setShowAnswer(false) }}>Previous</button>
                  <button className="cancel-button" type="button" onClick={() => { setCardIndex((current) => (current + 1) % records.length); setShowAnswer(false) }}>Next</button>
                  <button className="delete-task" type="button" onClick={() => deleteRecord(currentCard.id)} aria-label="Delete this flashcard">Delete</button>
                </div>
              </div>
            ) : !loading && <p className="tools-empty">Add a card above to start studying.</p>}
          </section>
        </>
      )}
      {feedback()}
    </div>
  )
}

export default WorkspaceTools
